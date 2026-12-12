import { Injectable } from '@nestjs/common';
import { parseTagSource, staleAfterMs, tagSourceRequired, validateTagLimits } from '@industrix/contracts';
import type { CreateTagInput, DeviceProtocol, ListTagsQuery, Paginated, TagDataType, TagDto, TagSource, UpdateTagInput } from '@industrix/contracts';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { isUniqueViolation } from '../../common/prisma/prisma-errors.js';
import { Errors } from '../../common/http/app-exception.js';
import { pageArgs, paginated } from '../../common/http/pagination.js';
import type { RequestMeta } from '../../common/http/request-context.js';
import { DomainEventBus } from '../../common/events/domain-events.js';
import { Prisma } from '../../generated/prisma/client.js';
import { primitiveRecord } from '../../common/utils/json.js';
import { AuditService, diffFields } from '../audit/audit.service.js';
import { PlantAccessService } from '../access/plant-access.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';

const tagInclude = {
  device: { select: { id: true, code: true, name: true, protocol: true, gateway: { select: { id: true, code: true } } } },
  plant: { select: { id: true, code: true, name: true } },
} satisfies Prisma.TagInclude;

type TagRow = Prisma.TagGetPayload<{ include: typeof tagInclude }>;

export function toTagDto(t: TagRow): TagDto {
  return {
    id: t.id,
    key: t.key,
    name: t.name,
    description: t.description,
    dataType: t.dataType,
    unit: t.unit,
    pollingIntervalMs: t.pollingIntervalMs,
    decimals: t.decimals,
    rangeMin: t.rangeMin,
    rangeMax: t.rangeMax,
    alarmLow: t.alarmLow,
    warnLow: t.warnLow,
    warnHigh: t.warnHigh,
    alarmHigh: t.alarmHigh,
    source: t.source === null ? null : primitiveRecord(t.source),
    isActive: t.isActive,
    staleAfterMs: staleAfterMs(t.pollingIntervalMs),
    device: { id: t.device.id, code: t.device.code, name: t.device.name, protocol: t.device.protocol },
    gateway: t.device.gateway,
    plant: t.plant,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

const PROTOCOL_LABELS: Record<DeviceProtocol, string> = { MODBUS_TCP: 'Modbus TCP', MODBUS_RTU: 'Modbus RTU', OPC_UA: 'OPC UA', MQTT: 'MQTT' };

/**
 * Validates a tag source against the device protocol and the tag data type and applies defaults.
 * Throws 400 with `source.<field>` paths. Returns null when no source is given and none is required.
 */
export function normalizeTagSource(protocol: DeviceProtocol, dataType: TagDataType, source: unknown): TagSource | null {
  if (source === undefined || source === null) {
    if (!tagSourceRequired(protocol)) return null;
    throw Errors.validation(`${PROTOCOL_LABELS[protocol]} tags need a source`, [
      { path: 'source', message: `Enter where the value comes from on the ${PROTOCOL_LABELS[protocol]} device` },
    ]);
  }
  const parsed = parseTagSource(protocol, dataType, source);
  if (!parsed.success) {
    throw Errors.validation(
      'Invalid tag source',
      parsed.issues.map((i) => ({ path: i.path ? `source.${i.path}` : 'source', message: i.message })),
    );
  }
  return parsed.data;
}

const jsonSource = (s: TagSource | null) => (s === null ? Prisma.DbNull : s);

@Injectable()
export class TagsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PlantAccessService,
    private readonly audit: AuditService,
    private readonly events: DomainEventBus,
  ) {}

  async list(user: AuthenticatedUser, q: ListTagsQuery): Promise<Paginated<TagDto>> {
    const where: Prisma.TagWhereInput = {
      plantId: this.access.scope(user, q.plantId),
      deviceId: q.deviceId,
      device: q.gatewayId ? { gatewayId: q.gatewayId } : undefined,
      dataType: q.dataType,
      isActive: q.isActive,
      ...(q.search
        ? { OR: [{ key: { contains: q.search, mode: 'insensitive' } }, { name: { contains: q.search, mode: 'insensitive' } }] }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.tag.findMany({ where, include: tagInclude, orderBy: [{ device: { code: 'asc' } }, { [q.sortBy]: q.sortOrder }], ...pageArgs(q) }),
      this.prisma.tag.count({ where }),
    ]);
    return paginated(rows.map(toTagDto), total, q);
  }

  async get(user: AuthenticatedUser, id: string): Promise<TagDto> {
    const t = await this.prisma.tag.findFirst({ where: { id, plantId: this.access.scope(user) }, include: tagInclude });
    if (!t) throw Errors.notFound('Tag');
    return toTagDto(t);
  }

  async create(input: CreateTagInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<TagDto> {
    const device = await this.prisma.device.findUnique({ where: { id: input.deviceId } });
    if (!device) throw Errors.validation('Device does not exist', [{ path: 'deviceId', message: 'Unknown device' }]);
    const { deviceId, source: rawSource, ...rest } = input;
    const source = normalizeTagSource(device.protocol, input.dataType, rawSource);
    const config = { ...rest, source };
    try {
      const tag = await this.prisma.$transaction(async (tx) => {
        const created = await tx.tag.create({ data: { ...rest, source: jsonSource(source), deviceId, plantId: device.plantId }, include: tagInclude });
        await this.audit.record(
          {
            action: 'TAG_CREATED',
            entityType: 'TAG',
            entityId: created.id,
            plantId: created.plantId,
            actorId: actor.id,
            meta,
            details: { ...config, deviceCode: device.code },
          },
          tx,
        );
        return created;
      });
      this.events.emit('config.changed', { entity: 'TAG', id: tag.id, plantId: tag.plantId, gatewayId: device.gatewayId });
      return toTagDto(tag);
    } catch (err) {
      if (isUniqueViolation(err)) throw Errors.conflict('This device already has a tag with this key', [{ path: 'key', message: 'Already in use on this device' }]);
      throw err;
    }
  }

  async update(id: string, input: UpdateTagInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<TagDto> {
    const before = await this.prisma.tag.findUnique({ where: { id }, include: { device: { select: { gatewayId: true, protocol: true } } } });
    if (!before) throw Errors.notFound('Tag');
    const { source: rawSource, ...fields } = input;
    const issues = validateTagLimits({ ...before, ...fields });
    if (issues.length > 0) throw Errors.validation('Invalid tag limits', issues.map((i) => ({ path: i.path, message: i.message })));
    // null clears the mapping explicitly (e.g. before moving the device to another protocol family).
    const source = rawSource === undefined ? undefined : rawSource === null ? null : normalizeTagSource(before.device.protocol, before.dataType, rawSource);
    const changes = source === undefined ? fields : { ...fields, source };

    await this.prisma.$transaction(async (tx) => {
      await tx.tag.update({ where: { id }, data: source === undefined ? fields : { ...fields, source: jsonSource(source) } });
      await this.audit.record(
        { action: 'TAG_UPDATED', entityType: 'TAG', entityId: id, plantId: before.plantId, actorId: actor.id, meta, details: diffFields(before, changes) },
        tx,
      );
    });
    this.events.emit('config.changed', { entity: 'TAG', id, plantId: before.plantId, gatewayId: before.device.gatewayId });
    return this.get(actor, id);
  }

  async setActive(id: string, isActive: boolean, actor: AuthenticatedUser, meta: RequestMeta): Promise<TagDto> {
    const t = await this.prisma.tag.findUnique({ where: { id }, include: { device: { select: { gatewayId: true } } } });
    if (!t) throw Errors.notFound('Tag');
    if (t.isActive !== isActive) {
      await this.prisma.$transaction(async (tx) => {
        await tx.tag.update({ where: { id }, data: { isActive } });
        await this.audit.record(
          { action: isActive ? 'TAG_ACTIVATED' : 'TAG_DEACTIVATED', entityType: 'TAG', entityId: id, plantId: t.plantId, actorId: actor.id, meta },
          tx,
        );
      });
      this.events.emit('config.changed', { entity: 'TAG', id, plantId: t.plantId, gatewayId: t.device.gatewayId });
    }
    return this.get(actor, id);
  }
}
