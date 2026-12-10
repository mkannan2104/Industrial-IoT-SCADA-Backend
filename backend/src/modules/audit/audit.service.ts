import { Injectable } from '@nestjs/common';
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from '@industrix/contracts';
import type { AuditAction, AuditEntityType, AuditLogDto, ListAuditQuery, Paginated } from '@industrix/contracts';
import { isPlainObject, jsonObject } from '../../common/utils/json.js';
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
  if (depth > 5) return value;
  if (Array.isArray(value)) return value.map((v: unknown) => redactSecrets(v, depth + 1));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? '[REDACTED]' : redactSecrets(v, depth + 1)]),
  );
}

/** Returns the fields whose values changed, as `{ field: { from, to } }`. */
export function diffFields<T extends object>(before: T, patch: Partial<T>): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const previous = new Map<string, unknown>(Object.entries(before));
  for (const [k, to] of Object.entries(patch)) {
    if (to === undefined) continue;
    const from = previous.get(k);
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[k] = { from, to };
  }
  return changes;
}

type Db = PrismaService | Prisma.TransactionClient;

const isAuditAction = (v: string): v is AuditAction => (AUDIT_ACTIONS as readonly string[]).includes(v);
const isEntityType = (v: string): v is AuditEntityType => (AUDIT_ENTITY_TYPES as readonly string[]).includes(v);

/** Rows are only written through record(), so unknown values indicate corruption. */
function asAuditAction(v: string): AuditAction {
  if (!isAuditAction(v)) throw new Error(`Unknown audit action in database: ${v}`);
  return v;
}

function asEntityType(v: string): AuditEntityType {
  if (!isEntityType(v)) throw new Error(`Unknown audit entity type in database: ${v}`);
  return v;
}

function toInputJson(v: unknown): Prisma.InputJsonValue | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  if (Array.isArray(v)) return v.map((x: unknown) => toInputJson(x));
  if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toInputJson(x)]));
  return null;
}

/** Normalises details to a JSON object (round-tripping through JSON turns dates into ISO strings). */
function toJson(value: unknown): Prisma.InputJsonObject {
  const parsed: unknown = JSON.parse(JSON.stringify(value ?? {}));
  return isPlainObject(parsed) ? Object.fromEntries(Object.entries(parsed).map(([k, x]) => [k, toInputJson(x)])) : {};
}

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
        details: toJson(redactSecrets(entry.details ?? {})),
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
        action: asAuditAction(r.action),
        entityType: asEntityType(r.entityType),
        entityId: r.entityId,
        plantId: r.plantId,
        actor: r.actor,
        actorLabel: r.actorLabel,
        ipAddress: r.ipAddress,
        userAgent: r.userAgent,
        details: jsonObject(r.details),
        occurredAt: r.occurredAt.toISOString(),
      })),
      total,
      q,
    );
  }
}
