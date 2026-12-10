import { Injectable } from '@nestjs/common';
import type {
  CreateUserInput,
  ListUsersQuery,
  Paginated,
  ResetUserPasswordInput,
  UpdateUserInput,
  UserDto,
} from '@industrix/contracts';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { isUniqueViolation } from '../../common/prisma/prisma-errors.js';
import { Errors } from '../../common/http/app-exception.js';
import { iso, pageArgs, paginated } from '../../common/http/pagination.js';
import type { RequestMeta } from '../../common/http/request-context.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditService, diffFields } from '../audit/audit.service.js';
import { PasswordService } from '../auth/password.service.js';
import { TokenService } from '../auth/token.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { PlantAssignmentService } from './plant-assignment.service.js';

const userInclude = {
  plantAssignments: { include: { plant: { select: { id: true, code: true, name: true } } }, orderBy: { plant: { name: 'asc' } } },
} satisfies Prisma.UserInclude;

type UserRow = Prisma.UserGetPayload<{ include: typeof userInclude }>;

export function toUserDto(u: UserRow): UserDto {
  return {
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    role: u.role,
    isActive: u.isActive,
    lastLoginAt: iso(u.lastLoginAt),
    createdAt: u.createdAt.toISOString(),
    updatedAt: u.updatedAt.toISOString(),
    plants: u.plantAssignments.map((a) => a.plant),
  };
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly assignments: PlantAssignmentService,
  ) {}

  async list(q: ListUsersQuery): Promise<Paginated<UserDto>> {
    const where: Prisma.UserWhereInput = {
      role: q.role,
      isActive: q.isActive,
      ...(q.search
        ? { OR: [{ email: { contains: q.search, mode: 'insensitive' } }, { fullName: { contains: q.search, mode: 'insensitive' } }] }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({ where, include: userInclude, orderBy: { [q.sortBy]: q.sortOrder }, ...pageArgs(q) }),
      this.prisma.user.count({ where }),
    ]);
    return paginated(rows.map(toUserDto), total, q);
  }

  async get(id: string): Promise<UserDto> {
    const user = await this.prisma.user.findUnique({ where: { id }, include: userInclude });
    if (!user) throw Errors.notFound('User');
    return toUserDto(user);
  }

  async create(input: CreateUserInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<UserDto> {
    const passwordHash = await this.passwords.hash(input.password);
    try {
      const id = await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { email: input.email, fullName: input.fullName, role: input.role, passwordHash },
        });
        if (input.role === 'OPERATOR' && input.plantIds.length > 0) {
          await this.assignments.replaceForUser(tx, user.id, input.plantIds);
        }
        await this.audit.record(
          {
            action: 'USER_CREATED',
            entityType: 'USER',
            entityId: user.id,
            actorId: actor.id,
            meta,
            details: { email: input.email, role: input.role, plantIds: input.role === 'OPERATOR' ? input.plantIds : [] },
          },
          tx,
        );
        return user.id;
      });
      return this.get(id);
    } catch (err) {
      if (isUniqueViolation(err)) throw Errors.conflict('A user with this email already exists', [{ path: 'email', message: 'Already in use' }]);
      throw err;
    }
  }

  async update(id: string, input: UpdateUserInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<UserDto> {
    const before = await this.prisma.user.findUnique({ where: { id } });
    if (!before) throw Errors.notFound('User');
    if (input.role && input.role !== 'ADMIN' && before.role === 'ADMIN') await this.assertNotLastAdmin(id, 'demote');

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data: input });
      // Administrators have implicit access to every plant; explicit assignments only apply to operators.
      if (input.role === 'ADMIN') await tx.plantAssignment.deleteMany({ where: { userId: id } });
      await this.audit.record(
        { action: 'USER_UPDATED', entityType: 'USER', entityId: id, actorId: actor.id, meta, details: diffFields(before, input) },
        tx,
      );
    });
    return this.get(id);
  }

  async setActive(id: string, isActive: boolean, actor: AuthenticatedUser, meta: RequestMeta): Promise<UserDto> {
    const before = await this.prisma.user.findUnique({ where: { id } });
    if (!before) throw Errors.notFound('User');
    if (!isActive) {
      if (id === actor.id) throw Errors.conflict('You cannot deactivate your own account');
      if (before.role === 'ADMIN') await this.assertNotLastAdmin(id, 'deactivate');
    }
    if (before.isActive !== isActive) {
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id }, data: { isActive } });
        await this.audit.record(
          { action: isActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED', entityType: 'USER', entityId: id, actorId: actor.id, meta },
          tx,
        );
      });
      if (!isActive) await this.tokens.revokeAllForUser(id);
    }
    return this.get(id);
  }

  async resetPassword(id: string, input: ResetUserPasswordInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<void> {
    const exists = await this.prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!exists) throw Errors.notFound('User');
    const passwordHash = await this.passwords.hash(input.password);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data: { passwordHash } });
      await this.audit.record({ action: 'USER_PASSWORD_RESET', entityType: 'USER', entityId: id, actorId: actor.id, meta }, tx);
    });
    await this.tokens.revokeAllForUser(id);
  }

  async setPlants(id: string, plantIds: string[], actor: AuthenticatedUser, meta: RequestMeta): Promise<UserDto> {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw Errors.notFound('User');
    if (user.role === 'ADMIN') throw Errors.conflict('Administrators have access to all plants; assignments apply to operators only');
    await this.prisma.$transaction(async (tx) => {
      const { added, removed } = await this.assignments.replaceForUser(tx, id, plantIds);
      await this.audit.record(
        { action: 'USER_PLANTS_ASSIGNED', entityType: 'USER', entityId: id, actorId: actor.id, meta, details: { added, removed } },
        tx,
      );
    });
    return this.get(id);
  }

  private async assertNotLastAdmin(id: string, action: 'demote' | 'deactivate'): Promise<void> {
    const others = await this.prisma.user.count({ where: { role: 'ADMIN', isActive: true, id: { not: id } } });
    if (others === 0) throw Errors.conflict(`Cannot ${action} the last active administrator`);
  }
}
