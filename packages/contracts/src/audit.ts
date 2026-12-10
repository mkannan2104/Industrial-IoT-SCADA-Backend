import { z } from 'zod';

export const AUDIT_ACTIONS = [
  'AUTH_LOGIN_SUCCEEDED',
  'AUTH_LOGIN_FAILED',
  'AUTH_LOGOUT',
  'AUTH_REFRESH_REUSE_DETECTED',
  'AUTH_PASSWORD_CHANGED',
  'USER_CREATED',
  'USER_UPDATED',
  'USER_DEACTIVATED',
  'USER_ACTIVATED',
  'USER_PASSWORD_RESET',
  'USER_PLANTS_ASSIGNED',
  'PLANT_CREATED',
  'PLANT_UPDATED',
  'PLANT_DEACTIVATED',
  'PLANT_ACTIVATED',
  'PLANT_USERS_ASSIGNED',
  'GATEWAY_CREATED',
  'GATEWAY_UPDATED',
  'GATEWAY_DEACTIVATED',
  'GATEWAY_ACTIVATED',
  'GATEWAY_CREDENTIALS_ROTATED',
  'GATEWAY_AUTH_FAILED',
  'DEVICE_CREATED',
  'DEVICE_UPDATED',
  'DEVICE_DEACTIVATED',
  'DEVICE_ACTIVATED',
  'DEVICE_CONNECTION_TEST_REQUESTED',
  'DEVICE_CONNECTION_TEST_COMPLETED',
  'TAG_CREATED',
  'TAG_UPDATED',
  'TAG_DEACTIVATED',
  'TAG_ACTIVATED',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_ENTITY_TYPES = ['USER', 'PLANT', 'GATEWAY', 'DEVICE', 'TAG', 'SESSION'] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

export const listAuditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  action: z.enum(AUDIT_ACTIONS).optional(),
  entityType: z.enum(AUDIT_ENTITY_TYPES).optional(),
  entityId: z.uuid().optional(),
  actorId: z.uuid().optional(),
  plantId: z.uuid().optional(),
  from: z.iso.datetime({ offset: true }).transform((s) => new Date(s)).optional(),
  to: z.iso.datetime({ offset: true }).transform((s) => new Date(s)).optional(),
});
export type ListAuditQuery = z.infer<typeof listAuditQuerySchema>;

export interface AuditLogDto {
  id: string;
  action: AuditAction;
  entityType: AuditEntityType;
  entityId: string | null;
  plantId: string | null;
  actor: { id: string; email: string; fullName: string } | null;
  /** Email used in the attempt, for failed logins where no actor exists. */
  actorLabel: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  /** Changed fields and context. Never contains secrets. */
  details: Record<string, unknown>;
  occurredAt: string;
}
