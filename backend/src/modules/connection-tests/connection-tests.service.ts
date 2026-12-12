import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import {
  DIAGNOSTIC_STEP_STATUSES,
  FINAL_DIAGNOSTIC_STATUSES,
  topics,
  type ConnectionTestDto,
  type ConnectionTestTarget,
  type DeviceProtocol,
  type DiagnosticProbe,
  type DiagnosticEvent,
  type DiagnosticRequest,
  type DiagnosticStepDto,
  type ListConnectionTestsQuery,
  type ProtocolConfig,
  type StartConnectionTestInput,
} from '@industrix/contracts';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { AppException, Errors } from '../../common/http/app-exception.js';
import type { RequestMeta } from '../../common/http/request-context.js';
import { DomainEventBus } from '../../common/events/domain-events.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { primitiveRecord } from '../../common/utils/json.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { PlantAccessService } from '../access/plant-access.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { BrokerProvisioningService } from '../broker/broker-provisioning.service.js';
import { normalizeProtocolConfig } from '../devices/devices.service.js';
import { describeProbe, probeForTag, probeForTarget, storedProbe } from './probe.js';
import { MessageRejectedError } from '../telemetry/ingestion-errors.js';

const ACTIVE = ['PENDING', 'RUNNING'] as const;
const MAX_STEPS = 25;
const EXPIRY_SWEEP_MS = 5_000;

const include = {
  gateway: { select: { id: true, code: true, plant: { select: { code: true } } } },
  device: { select: { id: true, code: true } },
  requestedBy: { select: { id: true, fullName: true } },
} satisfies Prisma.ConnectionTestInclude;
type Row = Prisma.ConnectionTestGetPayload<{ include: typeof include }>;

const storedStepsSchema = z.array(
  z.object({
    key: z.string(),
    label: z.string(),
    status: z.enum(DIAGNOSTIC_STEP_STATUSES),
    detail: z.string().nullable(),
    durationMs: z.number().nullable(),
    at: z.string(),
  }),
);
const metricsSchema = z.record(z.string(), z.number());

const iso = (d: Date | null) => (d ? d.toISOString() : null);
/** Plain object literals: Prisma's JSON input type needs an implicit index signature. */
const jsonSteps = (steps: DiagnosticStepDto[]) =>
  steps.map((s) => ({ key: s.key, label: s.label, status: s.status, detail: s.detail, durationMs: s.durationMs, at: s.at }));

/**
 * Gateway-executed connection tests. The platform cannot reach field networks (RS-485, plant LAN), so it asks the
 * gateway that owns the device to run a read-only test and records the progress the gateway reports.
 *
 * Lifecycle: PENDING (request sent) → RUNNING (gateway accepted / first step) → SUCCEEDED | FAILED, or TIMED_OUT
 * when the gateway does not finish before `expiresAt`. One active test per gateway, because a serial bus can only
 * carry one conversation at a time. Every state change is committed first, then pushed to the plant room.
 */
@Injectable()
export class ConnectionTestsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ConnectionTestsService.name);
  private sweepTimer: NodeJS.Timeout | null = null;
  private readonly expiryTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PlantAccessService,
    private readonly audit: AuditService,
    private readonly broker: BrokerProvisioningService,
    private readonly events: DomainEventBus,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    // Also covers tests left active by a previous process.
    this.sweepTimer = setInterval(() => void this.expireOverdue(), EXPIRY_SWEEP_MS);
    this.sweepTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    for (const t of this.expiryTimers.values()) clearTimeout(t);
    this.expiryTimers.clear();
  }

  async start(input: StartConnectionTestInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<ConnectionTestDto> {
    const target = await this.resolveTarget(input, actor);
    const { gateway } = target;
    if (gateway.status !== 'ONLINE') {
      throw new AppException(
        HttpStatus.CONFLICT,
        'GATEWAY_OFFLINE',
        `Gateway ${gateway.code} ${gateway.status === 'UNKNOWN' ? 'has not connected yet' : 'is offline'}. Connection tests run on the gateway, so it must be online.`,
      );
    }
    // Before anything is recorded: older gateway roles may need the request subscription.
    await this.broker.ensureGatewayAccess(gateway.plant.code, gateway.code);
    const probe = target.probe;
    await this.expireOverdue();

    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.config.health.connectionTestTimeoutSeconds * 1000);
    const id = randomUUID();
    await this.prisma.$transaction(async (tx) => {
      // Serialises concurrent starts for the same gateway so the "one active test" rule holds.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`connection-test:${gateway.id}`}))`;
      const active = await tx.connectionTest.findFirst({ where: { gatewayId: gateway.id, status: { in: [...ACTIVE] } }, select: { id: true } });
      if (active) {
        throw new AppException(HttpStatus.CONFLICT, 'TEST_IN_PROGRESS', `Gateway ${gateway.code} is already running a connection test; wait for it to finish.`, {
          testId: active.id,
        });
      }
      await tx.connectionTest.create({
        data: {
          id,
          plantId: gateway.plantId,
          gatewayId: gateway.id,
          deviceId: target.device?.id ?? null,
          protocol: target.protocol,
          config: target.config,
          probe,
          requestedById: actor.id,
          requestedAt: now,
          expiresAt,
        },
      });
      await this.audit.record(
        {
          action: 'DEVICE_CONNECTION_TEST_REQUESTED',
          entityType: target.device ? 'DEVICE' : 'GATEWAY',
          entityId: target.device?.id ?? gateway.id,
          plantId: gateway.plantId,
          actorId: actor.id,
          meta,
          details: { testId: id, gatewayCode: gateway.code, deviceCode: target.device?.code ?? null, protocol: target.protocol, reads: describeProbe(target.protocol, probe) },
        },
        tx,
      );
    });

    const request: DiagnosticRequest = {
      requestId: id,
      issuedAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      ...(target.device ? { device: target.device.code } : {}),
      protocol: target.protocol,
      config: target.config,
      probe,
    };
    try {
      await this.broker.publish(topics.diagnosticsRequest(gateway.plant.code, gateway.code), request);
    } catch (err) {
      await this.finish(id, { status: 'FAILED', errorCode: 'DELIVERY_FAILED', errorMessage: 'The request could not be delivered to the broker' });
      throw err;
    }
    this.scheduleExpiry(id, expiresAt);
    return this.publishState(id);
  }

  async get(user: AuthenticatedUser, id: string): Promise<ConnectionTestDto> {
    const row = await this.prisma.connectionTest.findFirst({ where: { id, plantId: this.access.scope(user) }, include });
    if (!row) throw Errors.notFound('Connection test');
    return this.toDto(row);
  }

  async list(user: AuthenticatedUser, q: ListConnectionTestsQuery): Promise<ConnectionTestDto[]> {
    const rows = await this.prisma.connectionTest.findMany({
      where: { plantId: this.access.scope(user), deviceId: q.deviceId, gatewayId: q.gatewayId },
      orderBy: { requestedAt: 'desc' },
      take: q.limit,
      include,
    });
    return rows.map((r) => this.toDto(r));
  }

  /**
   * Applies one gateway event. Unknown requests and requests of another gateway are rejected (acknowledged and
   * counted); events for finished tests are ignored, so late or duplicated (QoS 1) events are harmless.
   */
  async handleEvent(addr: { plantCode: string; gatewayCode: string }, event: DiagnosticEvent, receivedAt: Date): Promise<void> {
    const row = await this.prisma.connectionTest.findUnique({ where: { id: event.requestId }, include });
    if (!row || row.gateway.code !== addr.gatewayCode || row.gateway.plant.code !== addr.plantCode) {
      throw new MessageRejectedError('UNKNOWN_REQUEST', `No connection test ${event.requestId} for gateway ${addr.gatewayCode}`);
    }
    if (FINAL_DIAGNOSTIC_STATUSES.includes(row.status)) {
      this.logger.debug({ testId: row.id, type: event.type }, 'Ignoring event for a finished connection test');
      return;
    }

    if (event.type === 'accepted') {
      await this.prisma.connectionTest.updateMany({ where: { id: row.id, status: 'PENDING' }, data: { status: 'RUNNING', acceptedAt: receivedAt } });
    } else if (event.type === 'step') {
      const steps = this.steps(row);
      const step: DiagnosticStepDto = {
        key: event.step.key,
        label: event.step.label,
        status: event.step.status,
        detail: event.step.detail ?? null,
        durationMs: event.step.durationMs ?? null,
        at: receivedAt.toISOString(),
      };
      const index = steps.findIndex((s) => s.key === step.key);
      if (index >= 0) steps[index] = step;
      else if (steps.length < MAX_STEPS) steps.push(step);
      await this.prisma.connectionTest.updateMany({
        where: { id: row.id, status: { in: [...ACTIVE] } },
        data: { steps: jsonSteps(steps), status: 'RUNNING', acceptedAt: row.acceptedAt ?? receivedAt },
      });
    } else {
      const finished = await this.finish(row.id, {
        status: event.ok ? 'SUCCEEDED' : 'FAILED',
        summary: event.summary,
        errorCode: event.error?.code ?? null,
        errorMessage: event.error?.message ?? null,
        errorHint: event.error?.hint ?? null,
        metrics: event.metrics ?? {},
        // Steps the gateway left "running" ended with the test.
        steps: this.steps(row).map((s) => (s.status === 'running' ? { ...s, status: event.ok ? 'passed' : 'failed' } : s)),
        acceptedAt: row.acceptedAt ?? receivedAt,
      });
      if (!finished) return;
      await this.audit.record({
        action: 'DEVICE_CONNECTION_TEST_COMPLETED',
        entityType: row.deviceId ? 'DEVICE' : 'GATEWAY',
        entityId: row.deviceId ?? row.gatewayId,
        plantId: row.plantId,
        details: { testId: row.id, ok: event.ok, errorCode: event.error?.code ?? null, gatewayCode: row.gateway.code, deviceCode: row.device?.code ?? null },
      });
      return;
    }
    await this.publishState(row.id);
  }

  /** Marks active tests past their deadline as TIMED_OUT. */
  async expireOverdue(now: Date = new Date()): Promise<number> {
    const overdue = await this.prisma.connectionTest.findMany({
      where: { status: { in: [...ACTIVE] }, expiresAt: { lte: now } },
      select: { id: true, acceptedAt: true },
      take: 100,
    });
    let expired = 0;
    for (const t of overdue) {
      const done = await this.finish(t.id, {
        status: 'TIMED_OUT',
        errorCode: t.acceptedAt ? 'GATEWAY_TIMEOUT' : 'GATEWAY_NO_ACK',
        errorMessage: t.acceptedAt
          ? 'The gateway started the test but did not report a result before the deadline'
          : 'The gateway did not acknowledge the request (offline, or its firmware does not support connection tests)',
      }).catch((err: unknown) => {
        this.logger.error({ err, testId: t.id }, 'Failed to expire connection test');
        return false;
      });
      if (done) expired += 1;
    }
    return expired;
  }

  private async resolveTarget(input: StartConnectionTestInput, actor: AuthenticatedUser) {
    const gatewaySelect = { id: true, code: true, plantId: true, status: true, isActive: true, plant: { select: { code: true, isActive: true } } } as const;
    if ('deviceId' in input) {
      const device = await this.prisma.device.findFirst({
        where: { id: input.deviceId, plantId: this.access.scope(actor) },
        select: { id: true, code: true, isActive: true, protocol: true, protocolConfig: true, gateway: { select: gatewaySelect } },
      });
      if (!device) throw Errors.notFound('Device');
      if (!device.isActive) throw Errors.conflict('Device is deactivated; activate it before testing');
      this.assertGatewayUsable(device.gateway);
      let config: ProtocolConfig;
      try {
        config = normalizeProtocolConfig(device.protocol, primitiveRecord(device.protocolConfig));
      } catch (err) {
        if (err instanceof AppException) {
          throw Errors.validation('The saved protocol settings are incomplete; edit the device first', err.details);
        }
        throw err;
      }
      return {
        gateway: device.gateway,
        device: { id: device.id, code: device.code },
        protocol: device.protocol,
        config,
        probe: await this.deviceProbe(device.id, device.protocol, input.target),
      };
    }
    if (input.target && 'tagId' in input.target) {
      throw Errors.validation('Tags belong to saved devices', [{ path: 'target.tagId', message: 'Save the device first, or read a register/node' }]);
    }
    const gateway = await this.prisma.gateway.findFirst({ where: { id: input.gatewayId, plantId: this.access.scope(actor) }, select: gatewaySelect });
    if (!gateway) throw Errors.notFound('Gateway');
    this.assertGatewayUsable(gateway);
    const protocol: DeviceProtocol = input.protocol;
    return { gateway, device: null, protocol, config: normalizeProtocolConfig(protocol, input.protocolConfig), probe: probeForTarget(protocol, input.target) };
  }

  /**
   * What a saved device's test reads: the chosen tag, register or node; by default the first active mapped tag
   * (by key), else the protocol default (holding register 0 / ServerStatus.State).
   */
  private async deviceProbe(deviceId: string, protocol: DeviceProtocol, target: ConnectionTestTarget | undefined): Promise<DiagnosticProbe> {
    const select = { id: true, key: true, name: true, unit: true, dataType: true, source: true, isActive: true } as const;
    if (target && 'tagId' in target) {
      const tag = await this.prisma.tag.findFirst({ where: { id: target.tagId, deviceId }, select });
      if (!tag) throw Errors.validation('Unknown tag', [{ path: 'target.tagId', message: 'Select a tag of this device' }]);
      if (!tag.isActive) throw Errors.validation('Tag is deactivated', [{ path: 'target.tagId', message: 'Activate the tag first' }]);
      const probe = probeForTag(protocol, tag);
      if (!probe) throw Errors.validation('Tag is not mapped', [{ path: 'target.tagId', message: `Tag ${tag.key} has no source for ${protocol}; map it first` }]);
      return probe;
    }
    if (target || protocol === 'MQTT') return probeForTarget(protocol, target);
    const tags = await this.prisma.tag.findMany({ where: { deviceId, isActive: true, source: { not: Prisma.DbNull } }, select, orderBy: { key: 'asc' } });
    for (const tag of tags) {
      const probe = probeForTag(protocol, tag);
      if (probe) return probe;
    }
    return probeForTarget(protocol, undefined);
  }

  private assertGatewayUsable(gw: { code: string; isActive: boolean; plant: { isActive: boolean } }): void {
    if (!gw.isActive) throw Errors.conflict(`Gateway ${gw.code} is deactivated`);
    if (!gw.plant.isActive) throw Errors.conflict('The plant is deactivated');
  }

  /** Moves an active test to a final state. Returns false when it had already finished (race with expiry). */
  private async finish(
    id: string,
    data: {
      status: 'SUCCEEDED' | 'FAILED' | 'TIMED_OUT';
      summary?: string;
      errorCode?: string | null;
      errorMessage?: string | null;
      errorHint?: string | null;
      metrics?: Record<string, number>;
      steps?: DiagnosticStepDto[];
      acceptedAt?: Date;
    },
  ): Promise<boolean> {
    const res = await this.prisma.connectionTest.updateMany({
      where: { id, status: { in: [...ACTIVE] } },
      data: { ...data, steps: data.steps ? jsonSteps(data.steps) : undefined, finishedAt: new Date() },
    });
    const timer = this.expiryTimers.get(id);
    if (timer) clearTimeout(timer);
    this.expiryTimers.delete(id);
    if (res.count === 0) return false;
    await this.publishState(id);
    return true;
  }

  private scheduleExpiry(id: string, expiresAt: Date): void {
    const timer = setTimeout(
      () => {
        this.expiryTimers.delete(id);
        void this.expireOverdue();
      },
      Math.max(0, expiresAt.getTime() - Date.now()) + 50,
    );
    timer.unref();
    this.expiryTimers.set(id, timer);
  }

  private async publishState(id: string): Promise<ConnectionTestDto> {
    const row = await this.prisma.connectionTest.findUniqueOrThrow({ where: { id }, include });
    const dto = this.toDto(row);
    this.events.emit('connection-test.updated', dto);
    return dto;
  }

  private steps(row: Row): DiagnosticStepDto[] {
    const parsed = storedStepsSchema.safeParse(row.steps);
    if (!parsed.success) {
      this.logger.error({ testId: row.id }, 'Stored connection-test steps are malformed; starting a new list');
      return [];
    }
    return parsed.data;
  }

  private toDto(row: Row): ConnectionTestDto {
    const metrics = metricsSchema.safeParse(row.metrics);
    return {
      id: row.id,
      plantId: row.plantId,
      gateway: { id: row.gateway.id, code: row.gateway.code },
      device: row.device ? { id: row.device.id, code: row.device.code } : null,
      protocol: row.protocol,
      config: primitiveRecord(row.config),
      target: describeProbe(row.protocol, storedProbe(row.probe)),
      status: row.status,
      steps: this.steps(row),
      summary: row.summary,
      error: row.errorCode ? { code: row.errorCode, message: row.errorMessage ?? row.errorCode, hint: row.errorHint } : null,
      metrics: metrics.success ? metrics.data : {},
      requestedBy: row.requestedBy,
      requestedAt: row.requestedAt.toISOString(),
      acceptedAt: iso(row.acceptedAt),
      finishedAt: iso(row.finishedAt),
      expiresAt: row.expiresAt.toISOString(),
    };
  }
}
