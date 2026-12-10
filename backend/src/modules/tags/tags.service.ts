import { Injectable } from '@nestjs/common';
import { staleAfterMs, validateTagLimits } from '@industrix/contracts';
import type { CreateTagInput, ListTagsQuery, Paginated, TagDto, UpdateTagInput } from '@industrix/contracts';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { isUniqueViolation } from '../../common/prisma/prisma-errors.js';
import { Errors } from '../../common/http/app-exception.js';
import { pageArgs, paginated } from '../../common/http/pagination.js';
import type { RequestMeta } from '../../common/http/request-context.js';
import { DomainEventBus } from '../../common/events/domain-events.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditService, diffFields } from '../audit/audit.service.js';
import { PlantAccessService } from '../access/plant-access.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';

const tagInclude = {
  device: { select: { id: true, code: true, name: true, gateway: { select: { id: true, code: true } } } },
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
    isActive: t.isActive,
    staleAfterMs: staleAfterMs(t.pollingIntervalMs),
    device: { id: t.device.id, code: t.device.code, name: t.device.name },
    gateway: t.device.gateway,
    plant: t.plant,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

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
    const { deviceId, ...config } = input;
    try {
      const tag = await this.prisma.$transaction(async (tx) => {
        const created = await tx.tag.create({ data: { ...config, deviceId, plantId: device.plantId }, include: tagInclude });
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
    const before = await this.prisma.tag.findUnique({ where: { id }, include: { device: { select: { gatewayId: true } } } });
    if (!before) throw Errors.notFound('Tag');
    const issues = validateTagLimits({ ...before, ...input });
    if (issues.length > 0) throw Errors.validation('Invalid tag limits', issues.map((i) => ({ path: i.path, message: i.message })));

    await this.prisma.$transaction(async (tx) => {
      await tx.tag.update({ where: { id }, data: input });
      await this.audit.record(
        { action: 'TAG_UPDATED', entityType: 'TAG', entityId: id, plantId: before.plantId, actorId: actor.id, meta, details: diffFields(before, input) },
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
