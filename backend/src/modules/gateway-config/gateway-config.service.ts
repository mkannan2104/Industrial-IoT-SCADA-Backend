import { createHash } from 'node:crypto';
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  parseProtocolConfig,
  parseTagSource,
  topics,
  type GatewayConfigDevice,
  type GatewayConfigDto,
  type GatewayConfigNotice,
} from '@industrix/contracts';
import { DomainEventBus } from '../../common/events/domain-events.js';
import { Errors } from '../../common/http/app-exception.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { primitiveRecord } from '../../common/utils/json.js';
import { PlantAccessService } from '../access/plant-access.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { BrokerProvisioningService } from '../broker/broker-provisioning.service.js';

/** Coalesces bursts of configuration changes (e.g. creating ten tags) into one notice per gateway. */
const DEBOUNCE_MS = 500;
/** Safety net: re-checks every gateway, e.g. after the broker was unreachable or lost its retained messages. */
const RECONCILE_INTERVAL_MS = 5 * 60_000;
const RETRY_MS = 10_000;

/**
 * Builds the configuration a gateway needs to poll its devices and tells the gateway when it changes.
 *
 * The configuration (active devices with validated protocol settings, active tags with validated sources) is
 * served over HTTP to the gateway itself. Its `version` is a content hash; whenever it changes, a retained notice
 * `{ version, changedAt }` is published on `industrix/v1/{plant}/{gateway}/config`, so a gateway learns the current
 * version on (re)connect and downloads the configuration only when it differs.
 */
@Injectable()
export class GatewayConfigService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(GatewayConfigService.name);
  /** Last version published per gateway id (in-memory; a restart re-publishes identical retained notices once). */
  private readonly published = new Map<string, string>();
  private readonly pending = new Map<string, NodeJS.Timeout>();
  private reconcileTimer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PlantAccessService,
    private readonly broker: BrokerProvisioningService,
    private readonly events: DomainEventBus,
  ) {}

  onApplicationBootstrap(): void {
    this.unsubscribe = this.events.on('config.changed', async (e) => {
      const ids = e.gatewayId
        ? [e.gatewayId]
        : (await this.prisma.gateway.findMany({ where: { plantId: e.plantId }, select: { id: true } })).map((g) => g.id);
      for (const id of ids) this.schedule(id, DEBOUNCE_MS);
    });
    this.reconcileTimer = setInterval(() => void this.reconcile(), RECONCILE_INTERVAL_MS);
    this.reconcileTimer.unref();
    // First pass shortly after start, once the broker connection is up.
    this.schedule('*', 2_000);
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
  }

  /** Configuration for the authenticated gateway. Inactive gateways and plants get none. */
  async forGateway(gatewayId: string): Promise<GatewayConfigDto> {
    const config = await this.build(gatewayId);
    if (!config) throw Errors.forbidden('Gateway or plant is deactivated');
    return config;
  }

  /** The same configuration, for users who can see the gateway. */
  async forUser(user: AuthenticatedUser, gatewayId: string): Promise<GatewayConfigDto> {
    const gw = await this.prisma.gateway.findFirst({ where: { id: gatewayId, plantId: this.access.scope(user) }, select: { id: true } });
    if (!gw) throw Errors.notFound('Gateway');
    const config = await this.build(gatewayId, { includeInactive: true });
    if (!config) throw Errors.notFound('Gateway');
    return config;
  }

  /** Returns null for an unknown gateway, or an inactive gateway/plant unless `includeInactive`. */
  async build(gatewayId: string, opts: { includeInactive?: boolean } = {}): Promise<GatewayConfigDto | null> {
    const gw = await this.prisma.gateway.findUnique({
      where: { id: gatewayId },
      select: {
        code: true,
        isActive: true,
        plant: { select: { code: true, isActive: true } },
        devices: {
          where: { isActive: true },
          orderBy: { code: 'asc' },
          select: {
            code: true,
            name: true,
            type: true,
            protocol: true,
            protocolConfig: true,
            tags: {
              where: { isActive: true },
              orderBy: { key: 'asc' },
              select: { key: true, name: true, dataType: true, unit: true, pollingIntervalMs: true, source: true },
            },
          },
        },
      },
    });
    if (!gw || (!opts.includeInactive && (!gw.isActive || !gw.plant.isActive))) return null;

    const devices: GatewayConfigDevice[] = gw.devices.map((d) => {
      const settings = parseProtocolConfig(d.protocol, primitiveRecord(d.protocolConfig));
      return {
        code: d.code,
        name: d.name,
        type: d.type,
        protocol: d.protocol,
        protocolConfig: settings.success ? settings.data : null,
        tags: d.tags.map((t) => {
          const source = t.source === null ? null : parseTagSource(d.protocol, t.dataType, t.source);
          return {
            key: t.key,
            name: t.name,
            dataType: t.dataType,
            unit: t.unit,
            pollingIntervalMs: t.pollingIntervalMs,
            source: source?.success ? source.data : null,
          };
        }),
      };
    });
    const content = { plantCode: gw.plant.code, gatewayCode: gw.code, devices };
    const version = createHash('sha256').update(JSON.stringify(content)).digest('hex');
    return { version, generatedAt: new Date().toISOString(), ...content };
  }

  private schedule(gatewayId: string, delayMs: number): void {
    if (this.pending.has(gatewayId)) return;
    const timer = setTimeout(() => {
      this.pending.delete(gatewayId);
      const run = gatewayId === '*' ? this.reconcile() : this.notify(gatewayId);
      run.catch((err: unknown) => {
        this.logger.warn({ err, gatewayId }, `Publishing the gateway configuration notice failed; retrying in ${RETRY_MS / 1000} s`);
        this.schedule(gatewayId, RETRY_MS);
      });
    }, delayMs);
    timer.unref();
    this.pending.set(gatewayId, timer);
  }

  /** Publishes the retained notice for every active gateway whose configuration changed since the last notice. */
  async reconcile(): Promise<void> {
    const gateways = await this.prisma.gateway.findMany({ where: { isActive: true, plant: { isActive: true } }, select: { id: true } });
    for (const g of gateways) await this.notify(g.id);
  }

  /** Publishes the retained notice for one gateway if its configuration version changed. */
  async notify(gatewayId: string): Promise<void> {
    const config = await this.build(gatewayId);
    if (!config) return;
    if (this.published.get(gatewayId) === config.version) return;
    await this.broker.ensureGatewayAccess(config.plantCode, config.gatewayCode);
    const notice: GatewayConfigNotice = { version: config.version, changedAt: new Date().toISOString() };
    await this.broker.publish(topics.config(config.plantCode, config.gatewayCode), notice, { retain: true });
    this.published.set(gatewayId, config.version);
    this.logger.log({ gateway: config.gatewayCode, version: config.version.slice(0, 12) }, 'Published gateway configuration notice');
  }
}
