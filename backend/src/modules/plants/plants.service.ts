import { Injectable } from '@nestjs/common';
import type { CreatePlantInput, ListPlantsQuery, Paginated, PlantDto, PlantUserDto, UpdatePlantInput } from '@industrix/contracts';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { isUniqueViolation } from '../../common/prisma/prisma-errors.js';
import { Errors } from '../../common/http/app-exception.js';
import { pageArgs, paginated } from '../../common/http/pagination.js';
import type { RequestMeta } from '../../common/http/request-context.js';
import { DomainEventBus } from '../../common/events/domain-events.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditService, diffFields } from '../audit/audit.service.js';
import { PlantAccessService } from '../access/plant-access.service.js';
import { PlantAssignmentService } from '../users/plant-assignment.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';

const plantInclude = {
  _count: { select: { gateways: true, devices: true, assignments: true } },
} satisfies Prisma.PlantInclude;

type PlantRow = Prisma.PlantGetPayload<{ include: typeof plantInclude }>;

function toPlantDto(p: PlantRow): PlantDto {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    description: p.description,
    location: p.location,
    timezone: p.timezone,
    isActive: p.isActive,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    counts: { gateways: p._count.gateways, devices: p._count.devices, users: p._count.assignments },
  };
}

@Injectable()
export class PlantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PlantAccessService,
    private readonly audit: AuditService,
    private readonly assignments: PlantAssignmentService,
    private readonly events: DomainEventBus,
  ) {}

  async list(user: AuthenticatedUser, q: ListPlantsQuery): Promise<Paginated<PlantDto>> {
    const where: Prisma.PlantWhereInput = {
      id: this.access.scope(user),
      isActive: q.isActive,
      ...(q.search
        ? {
            OR: [
              { name: { contains: q.search, mode: 'insensitive' } },
              { code: { contains: q.search, mode: 'insensitive' } },
              { location: { contains: q.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.plant.findMany({ where, include: plantInclude, orderBy: { [q.sortBy]: q.sortOrder }, ...pageArgs(q) }),
      this.prisma.plant.count({ where }),
    ]);
    return paginated(rows.map(toPlantDto), total, q);
  }

  /** Out-of-scope plants are reported as not found, so their existence is not disclosed. */
  async get(user: AuthenticatedUser, id: string): Promise<PlantDto> {
    if (!this.access.canAccess(user, id)) throw Errors.notFound('Plant');
    const plant = await this.prisma.plant.findUnique({ where: { id }, include: plantInclude });
    if (!plant) throw Errors.notFound('Plant');
    return toPlantDto(plant);
  }

  async create(input: CreatePlantInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<PlantDto> {
    try {
      const plant = await this.prisma.$transaction(async (tx) => {
        const created = await tx.plant.create({ data: input, include: plantInclude });
        await this.audit.record(
          { action: 'PLANT_CREATED', entityType: 'PLANT', entityId: created.id, plantId: created.id, actorId: actor.id, meta, details: { ...input } },
          tx,
        );
        return created;
      });
      return toPlantDto(plant);
    } catch (err) {
      if (isUniqueViolation(err)) throw Errors.conflict('A plant with this code already exists', [{ path: 'code', message: 'Already in use' }]);
      throw err;
    }
  }

  async update(id: string, input: UpdatePlantInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<PlantDto> {
    const before = await this.prisma.plant.findUnique({ where: { id } });
    if (!before) throw Errors.notFound('Plant');
    await this.prisma.$transaction(async (tx) => {
      await tx.plant.update({ where: { id }, data: input });
      await this.audit.record(
        { action: 'PLANT_UPDATED', entityType: 'PLANT', entityId: id, plantId: id, actorId: actor.id, meta, details: diffFields(before, input) },
        tx,
      );
    });
    return this.get(actor, id);
  }

  /** Deactivated plants keep their history; their telemetry is rejected and operators lose access. */
  async setActive(id: string, isActive: boolean, actor: AuthenticatedUser, meta: RequestMeta): Promise<PlantDto> {
    const before = await this.prisma.plant.findUnique({ where: { id } });
    if (!before) throw Errors.notFound('Plant');
    if (before.isActive !== isActive) {
      await this.prisma.$transaction(async (tx) => {
        await tx.plant.update({ where: { id }, data: { isActive } });
        await this.audit.record(
          { action: isActive ? 'PLANT_ACTIVATED' : 'PLANT_DEACTIVATED', entityType: 'PLANT', entityId: id, plantId: id, actorId: actor.id, meta },
          tx,
        );
      });
      this.events.emit('config.changed', { entity: 'PLANT', id, plantId: id, gatewayId: null });
    }
    return this.get(actor, id);
  }

  async listUsers(id: string): Promise<PlantUserDto[]> {
    const plant = await this.prisma.plant.findUnique({ where: { id }, select: { id: true } });
    if (!plant) throw Errors.notFound('Plant');
    const rows = await this.prisma.plantAssignment.findMany({
      where: { plantId: id },
      include: { user: { select: { id: true, email: true, fullName: true, role: true, isActive: true } } },
      orderBy: { user: { fullName: 'asc' } },
    });
    return rows.map((r) => r.user);
  }

  async setUsers(id: string, userIds: string[], actor: AuthenticatedUser, meta: RequestMeta): Promise<PlantUserDto[]> {
    const plant = await this.prisma.plant.findUnique({ where: { id }, select: { id: true } });
    if (!plant) throw Errors.notFound('Plant');
    await this.prisma.$transaction(async (tx) => {
      const { added, removed } = await this.assignments.replaceForPlant(tx, id, userIds);
      await this.audit.record(
        { action: 'PLANT_USERS_ASSIGNED', entityType: 'PLANT', entityId: id, plantId: id, actorId: actor.id, meta, details: { added, removed } },
        tx,
      );
    });
    return this.listUsers(id);
  }
}
