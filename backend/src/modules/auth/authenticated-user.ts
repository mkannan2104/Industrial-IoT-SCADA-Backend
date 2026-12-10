import type { Role } from '@industrix/contracts';

/** The principal attached to every authenticated request and socket. */
export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  /** Assigned plant ids; null for administrators (all plants). */
  plantIds: string[] | null;
}
