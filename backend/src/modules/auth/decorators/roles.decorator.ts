import { SetMetadata } from '@nestjs/common';
import type { Role } from '@industrix/contracts';

export const ROLES_KEY = 'industrix:roles';
/** Restricts a controller or route to the given roles. Without it any authenticated user passes. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
