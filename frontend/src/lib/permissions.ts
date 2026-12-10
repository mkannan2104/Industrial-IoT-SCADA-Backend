import type { AuthUser } from '@industrix/contracts';

export type Permission =
  | 'plants:manage'
  | 'gateways:manage'
  | 'devices:manage'
  | 'tags:manage'
  | 'users:manage'
  | 'audit:view'
  | 'ingestion:view';

/** Operators are read-only. Every permission below maps to an ADMIN-only backend route. */
export function can(user: AuthUser | null | undefined, permission: Permission): boolean {
  if (!user) return false;
  void permission;
  return user.role === 'ADMIN';
}
