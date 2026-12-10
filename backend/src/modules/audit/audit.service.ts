import { Injectable } from '@nestjs/common';
import type { AuditAction, AuditEntityType, AuditLogDto, ListAuditQuery, Paginated } from '@industrix/contracts';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { RequestMeta } from '../../common/http/request-context.js';
import { pageArgs, paginated } from '../../common/http/pagination.js';

export interface AuditEntry {
  action: AuditAction;
  entityType: AuditEntityType;
  entityId?: string | null;
  plantId?: string | null;
  actorId?: string | null;
  actorLabel?: string | null;
  meta?: RequestMeta;
  details?: Record<string, unknown>;
}

const SECRET_KEY = /pass(word)?|secret|token|credential|hash/i;

/** Removes anything that looks like a secret before it reaches the audit table. */
export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SECRET_KEY.test(k) ? '[REDACTED]' : redactSecrets(v, depth + 1)]),
  );
}

/** Returns the fields whose values changed, as `{ field: { from, to } }`. */
export function diffFields<T extends object>(before: T, patch: Partial<T>): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [k, to] of Object.entries(patch)) {
    if (to === undefined) continue;
    const from = (before as Record<string, unknown>)[k];
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[k] = { from, to };
  }
  return changes;
}

type Db = PrismaService | Prisma.TransactionClient;

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /** Writes an audit record. Pass the transaction client to make the record atomic with the change. */
  async record(entry: AuditEntry, db: Db = this.prisma): Promise<void> {
    await db.auditLog.create({
      data: {
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        plantId: entry.plantId ?? null,
        actorId: entry.actorId ?? null,
        actorLabel: entry.actorLabel?.slice(0, 254) ?? null,
        ipAddress: entry.meta?.ipAddress ?? null,
        userAgent: entry.meta?.userAgent ?? null,
        details: (redactSecrets(entry.details ?? {}) ?? {}) as Prisma.InputJsonValue,
      },
    });
  }

  async list(q: ListAuditQuery): Promise<Paginated<AuditLogDto>> {
    const where: Prisma.AuditLogWhereInput = {
      action: q.action,
      entityType: q.entityType,
      entityId: q.entityId,
      actorId: q.actorId,
      plantId: q.plantId,
      occurredAt: q.from || q.to ? { gte: q.from, lte: q.to } : undefined,
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { occurredAt: 'desc' },
        include: { actor: { select: { id: true, email: true, fullName: true } } },
        ...pageArgs(q),
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return paginated(
      rows.map((r) => ({
        id: r.id,
        action: r.action as AuditAction,
        entityType: r.entityType as AuditEntityType,
        entityId: r.entityId,
        plantId: r.plantId,
        actor: r.actor,
        actorLabel: r.actorLabel,
        ipAddress: r.ipAddress,
        userAgent: r.userAgent,
        details: (r.details ?? {}) as Record<string, unknown>,
        occurredAt: r.occurredAt.toISOString(),
      })),
      total,
      q,
    );
  }
}
