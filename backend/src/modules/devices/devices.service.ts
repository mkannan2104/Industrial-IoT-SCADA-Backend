import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  parseProtocolConfig,
  sameSourceFamily,
  type CreateDeviceInput,
  type DeviceDto,
  type DeviceProtocol,
  type ListDevicesQuery,
  type Paginated,
  type ProtocolConfig,
  type UpdateDeviceInput,
} from '@industrix/contracts';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { isUniqueViolation } from '../../common/prisma/prisma-errors.js';
import { AppException, Errors } from '../../common/http/app-exception.js';
import { iso, pageArgs, paginated } from '../../common/http/pagination.js';
import type { RequestMeta } from '../../common/http/request-context.js';
import { DomainEventBus } from '../../common/events/domain-events.js';
import { Prisma } from '../../generated/prisma/client.js';
import { busConflicts } from './bus-rules.js';
import { primitiveRecord } from '../../common/utils/json.js';
import { AuditService, diffFields } from '../audit/audit.service.js';
import { PlantAccessService } from '../access/plant-access.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';

/** Validates settings for the protocol and applies defaults; 400 with `protocolConfig.<field>` paths otherwise. */
export function normalizeProtocolConfig(protocol: DeviceProtocol, config: unknown): ProtocolConfig {
  const parsed = parseProtocolConfig(protocol, config);
  if (!parsed.success) {
    throw Errors.validation(
      `Invalid ${protocol} settings`,
      parsed.issues.map((i) => ({ path: i.path ? `protocolConfig.${i.path}` : 'protocolConfig', message: i.message })),
    );
  }
  return parsed.data;
}

const FIELD_BUS_PROTOCOLS: readonly DeviceProtocol[] = ['MODBUS_RTU', 'MODBUS_TCP'];

/**
 * Rejects settings that clash with other active devices on the same gateway (shared RS-485 line, duplicate Modbus
 * TCP unit). Runs inside the write transaction under a per-gateway lock, so concurrent saves cannot both pass.
 */
async function assertBusConsistent(
  tx: Prisma.TransactionClient,
  candidate: { id?: string; gatewayId: string; protocol: DeviceProtocol; config: ProtocolConfig },
): Promise<void> {
  if (!FIELD_BUS_PROTOCOLS.includes(candidate.protocol)) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`device-bus:${candidate.gatewayId}`}))`;
  const peers = await tx.device.findMany({
    where: { gatewayId: candidate.gatewayId, isActive: true, protocol: candidate.protocol },
    select: { id: true, code: true, protocol: true, protocolConfig: true },
  });
  const issues = busConflicts(candidate, peers);
  if (issues.length > 0) {
    throw new AppException(HttpStatus.CONFLICT, 'BUS_CONFLICT', 'These settings clash with other devices on the same gateway', issues);
  }
}

const deviceInclude = {
  gateway: { select: { id: true, code: true, name: true } },
  plant: { select: { id: true, code: true, name: true } },
  _count: { select: { tags: true } },
} satisfies Prisma.DeviceInclude;

type DeviceRow = Prisma.DeviceGetPayload<{ include: typeof deviceInclude }>;

@Injectable()
export class DevicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PlantAccessService,
    private readonly audit: AuditService,
    private readonly events: DomainEventBus,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private toDto = (d: DeviceRow): DeviceDto => ({
    id: d.id,
    code: d.code,
    name: d.name,
    description: d.description,
    type: d.type,
    protocol: d.protocol,
    manufacturer: d.manufacturer,
    model: d.model,
    serialNumber: d.serialNumber,
    protocolConfig: primitiveRecord(d.protocolConfig),
    gateway: d.gateway,
    plant: d.plant,
    status: d.status,
    isActive: d.isActive,
    lastSeenAt: iso(d.lastSeenAt),
    statusChangedAt: iso(d.statusChangedAt),
    offlineTimeoutSeconds: d.offlineTimeoutSeconds,
    effectiveOfflineTimeoutSeconds: d.offlineTimeoutSeconds ?? this.config.health.defaultOfflineTimeoutSeconds,
    tagCount: d._count.tags,
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
  });

  async list(user: AuthenticatedUser, q: ListDevicesQuery): Promise<Paginated<DeviceDto>> {
    const where: Prisma.DeviceWhereInput = {
      plantId: this.access.scope(user, q.plantId),
      gatewayId: q.gatewayId,
      type: q.type,
      status: q.status,
      isActive: q.isActive,
      ...(q.search
        ? { OR: [{ code: { contains: q.search, mode: 'insensitive' } }, { name: { contains: q.search, mode: 'insensitive' } }] }
        : {}),
    };
    const orderBy: Prisma.DeviceOrderByWithRelationInput =
      q.sortBy === 'lastSeenAt' ? { lastSeenAt: { sort: q.sortOrder, nulls: 'last' } } : { [q.sortBy]: q.sortOrder };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.device.findMany({ where, include: deviceInclude, orderBy, ...pageArgs(q) }),
      this.prisma.device.count({ where }),
    ]);
    return paginated(rows.map(this.toDto), total, q);
  }

  async get(user: AuthenticatedUser, id: string): Promise<DeviceDto> {
    const d = await this.prisma.device.findFirst({ where: { id, plantId: this.access.scope(user) }, include: deviceInclude });
    if (!d) throw Errors.notFound('Device');
    return this.toDto(d);
  }

  async create(input: CreateDeviceInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<DeviceDto> {
    const gateway = await this.prisma.gateway.findUnique({ where: { id: input.gatewayId } });
    if (!gateway) throw Errors.validation('Gateway does not exist', [{ path: 'gatewayId', message: 'Unknown gateway' }]);
    const protocolConfig = normalizeProtocolConfig(input.protocol, input.protocolConfig);
    try {
      const device = await this.prisma.$transaction(async (tx) => {
        await assertBusConsistent(tx, { gatewayId: gateway.id, protocol: input.protocol, config: protocolConfig });
        const created = await tx.device.create({
          data: {
            gatewayId: gateway.id,
            plantId: gateway.plantId,
            code: input.code,
            name: input.name,
            description: input.description,
            type: input.type,
            protocol: input.protocol,
            manufacturer: input.manufacturer,
            model: input.model,
            serialNumber: input.serialNumber,
            protocolConfig,
            offlineTimeoutSeconds: input.offlineTimeoutSeconds,
          },
          include: deviceInclude,
        });
        await this.audit.record(
          {
            action: 'DEVICE_CREATED',
            entityType: 'DEVICE',
            entityId: created.id,
            plantId: created.plantId,
            actorId: actor.id,
            meta,
            details: { code: input.code, name: input.name, type: input.type, protocol: input.protocol, gatewayCode: gateway.code },
          },
          tx,
        );
        return created;
      });
      this.events.emit('config.changed', { entity: 'DEVICE', id: device.id, plantId: device.plantId, gatewayId: device.gatewayId });
      return this.toDto(device);
    } catch (err) {
      if (isUniqueViolation(err)) throw Errors.conflict('This gateway already has a device with this code', [{ path: 'code', message: 'Already in use on this gateway' }]);
      throw err;
    }
  }

  async update(id: string, input: UpdateDeviceInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<DeviceDto> {
    const before = await this.prisma.device.findUnique({ where: { id } });
    if (!before) throw Errors.notFound('Device');
    const data = { ...input };
    const protocol = input.protocol ?? before.protocol;
    const settingsChanged = input.protocol !== undefined || input.protocolConfig !== undefined;
    if (settingsChanged) {
      // Settings are validated against the resulting protocol, so changing the protocol requires matching settings.
      data.protocolConfig = normalizeProtocolConfig(protocol, input.protocolConfig ?? primitiveRecord(before.protocolConfig));
    }
    await this.prisma.$transaction(async (tx) => {
      if (!sameSourceFamily(before.protocol, protocol)) {
        // Tag sources are protocol-specific (registers vs nodes); they must be cleared deliberately, not reinterpreted.
        const mapped = await tx.tag.count({ where: { deviceId: id, source: { not: Prisma.DbNull } } });
        if (mapped > 0) {
          throw new AppException(
            HttpStatus.CONFLICT,
            'TAGS_MAPPED',
            `${mapped} tag${mapped === 1 ? ' is' : 's are'} mapped for ${before.protocol}; clear their sources before switching to ${protocol}`,
            { count: mapped },
          );
        }
      }
      if (settingsChanged && before.isActive && data.protocolConfig) {
        await assertBusConsistent(tx, { id, gatewayId: before.gatewayId, protocol, config: data.protocolConfig });
      }
      await tx.device.update({ where: { id }, data });
      await this.audit.record(
        { action: 'DEVICE_UPDATED', entityType: 'DEVICE', entityId: id, plantId: before.plantId, actorId: actor.id, meta, details: diffFields(before, input) },
        tx,
      );
    });
    this.events.emit('config.changed', { entity: 'DEVICE', id, plantId: before.plantId, gatewayId: before.gatewayId });
    return this.get(actor, id);
  }

  async setActive(id: string, isActive: boolean, actor: AuthenticatedUser, meta: RequestMeta): Promise<DeviceDto> {
    const d = await this.prisma.device.findUnique({ where: { id } });
    if (!d) throw Errors.notFound('Device');
    if (d.isActive !== isActive) {
      await this.prisma.$transaction(async (tx) => {
        if (isActive) {
          // Reactivating puts the device back on its bus; it must not clash with devices added meanwhile.
          const parsed = parseProtocolConfig(d.protocol, d.protocolConfig);
          if (parsed.success) await assertBusConsistent(tx, { id, gatewayId: d.gatewayId, protocol: d.protocol, config: parsed.data });
        }
        await tx.device.update({ where: { id }, data: { isActive } });
        await this.audit.record(
          { action: isActive ? 'DEVICE_ACTIVATED' : 'DEVICE_DEACTIVATED', entityType: 'DEVICE', entityId: id, plantId: d.plantId, actorId: actor.id, meta },
          tx,
        );
      });
      this.events.emit('config.changed', { entity: 'DEVICE', id, plantId: d.plantId, gatewayId: d.gatewayId });
    }
    return this.get(actor, id);
  }
}
