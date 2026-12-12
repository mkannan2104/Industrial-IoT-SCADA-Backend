import { createHash } from 'node:crypto';
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  parseProtocolConfig,
  parseTagSource,
  topics,
  type DeviceConfigDto,
  type DeviceConfigNotice,
} from '@industrix/contracts';
import { DomainEventBus } from '../../common/events/domain-events.js';
import { Errors } from '../../common/http/app-exception.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { primitiveRecord } from '../../common/utils/json.js';
import { PlantAccessService } from '../access/plant-access.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { BrokerProvisioningService } from '../broker/broker-provisioning.service.js';

/** Coalesces bursts of configuration changes (e.g. creating ten tags) into one notice per device. */
const DEBOUNCE_MS = 500;
/** Safety net: re-checks every device, e.g. after the broker was unreachable or lost its retained messages. */
const RECONCILE_INTERVAL_MS = 5 * 60_000;
const RETRY_MS = 10_000;
const RECONCILE_ALL = '*';

/**
 * Builds the configuration a device's agent needs to poll its equipment and tells the agent when it changes.
 *
 * The configuration (validated protocol settings, active tags with validated sources) is served over HTTP to the
 * device itself. Its `version` is a content hash; whenever it changes, a retained notice `{ version, changedAt }`
 * is published on `industrix/v1/{plant}/{device}/config`, so the agent learns the current version on (re)connect
 * and downloads the configuration only when it differs.
 */
@Injectable()
export class DeviceConfigService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DeviceConfigService.name);
  /** Last version published per device id (in-memory; a restart re-publishes identical retained notices once). */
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
      const ids = e.deviceId
        ? [e.deviceId]
        : (await this.prisma.device.findMany({ where: { plantId: e.plantId }, select: { id: true } })).map((d) => d.id);
      for (const id of ids) this.schedule(id, DEBOUNCE_MS);
    });
    this.reconcileTimer = setInterval(() => void this.reconcile(), RECONCILE_INTERVAL_MS);
    this.reconcileTimer.unref();
    // First pass shortly after start, once the broker connection is up.
    this.schedule(RECONCILE_ALL, 2_000);
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
  }

  /** Configuration for the authenticated device. Inactive devices and plants get none. */
  async forDevice(deviceId: string): Promise<DeviceConfigDto> {
    const config = await this.build(deviceId);
    if (!config) throw Errors.forbidden('Device or plant is deactivated');
    return config;
  }

  /** The same configuration, for users who can see the device. */
  async forUser(user: AuthenticatedUser, deviceId: string): Promise<DeviceConfigDto> {
    const device = await this.prisma.device.findFirst({ where: { id: deviceId, plantId: this.access.scope(user) }, select: { id: true } });
    if (!device) throw Errors.notFound('Device');
    const config = await this.build(deviceId, { includeInactive: true });
    if (!config) throw Errors.notFound('Device');
    return config;
  }

  /** Returns null for an unknown device, or an inactive device/plant unless `includeInactive`. */
  async build(deviceId: string, opts: { includeInactive?: boolean } = {}): Promise<DeviceConfigDto | null> {
    const d = await this.prisma.device.findUnique({
      where: { id: deviceId },
      select: {
        code: true,
        name: true,
        type: true,
        protocol: true,
        protocolConfig: true,
        isActive: true,
        plant: { select: { code: true, isActive: true } },
        tags: {
          where: { isActive: true },
          orderBy: { key: 'asc' },
          select: { key: true, name: true, dataType: true, unit: true, pollingIntervalMs: true, source: true },
        },
      },
    });
    if (!d || (!opts.includeInactive && (!d.isActive || !d.plant.isActive))) return null;

    const settings = parseProtocolConfig(d.protocol, primitiveRecord(d.protocolConfig));
    const content = {
      plantCode: d.plant.code,
      deviceCode: d.code,
      name: d.name,
      type: d.type,
      protocol: d.protocol,
      protocolConfig: settings.success ? settings.data : null,
      isActive: d.isActive && d.plant.isActive,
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
    const version = createHash('sha256').update(JSON.stringify(content)).digest('hex');
    return { version, generatedAt: new Date().toISOString(), ...content };
  }

  private schedule(deviceId: string, delayMs: number): void {
    if (this.pending.has(deviceId)) return;
    const timer = setTimeout(() => {
      this.pending.delete(deviceId);
      const run = deviceId === RECONCILE_ALL ? this.reconcile() : this.notify(deviceId);
      run.catch((err: unknown) => {
        this.logger.warn({ err, deviceId }, `Publishing the device configuration notice failed; retrying in ${RETRY_MS / 1000} s`);
        this.schedule(deviceId, RETRY_MS);
      });
    }, delayMs);
    timer.unref();
    this.pending.set(deviceId, timer);
  }

  /** Publishes the retained notice for every active device whose configuration changed since the last notice. */
  async reconcile(): Promise<void> {
    const devices = await this.prisma.device.findMany({ where: { isActive: true, plant: { isActive: true } }, select: { id: true } });
    for (const d of devices) await this.notify(d.id);
  }

  /** Publishes the retained notice for one device if its configuration version changed. */
  async notify(deviceId: string): Promise<void> {
    const config = await this.build(deviceId);
    if (!config) return;
    if (this.published.get(deviceId) === config.version) return;
    await this.broker.ensureDeviceAccess(config.plantCode, config.deviceCode);
    const notice: DeviceConfigNotice = { version: config.version, changedAt: new Date().toISOString() };
    await this.broker.publish(topics.config(config.plantCode, config.deviceCode), notice, { retain: true });
    this.published.set(deviceId, config.version);
    this.logger.log({ device: config.deviceCode, version: config.version.slice(0, 12) }, 'Published device configuration notice');
  }
}
