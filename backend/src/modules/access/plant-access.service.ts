import { Injectable } from '@nestjs/common';
import { Errors } from '../../common/http/app-exception.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';

/**
 * Plant-level authorization. Administrators see every plant; operators only their assigned plants.
 * Services combine `scope()` into every query so that out-of-scope rows are never loaded.
 */
@Injectable()
export class PlantAccessService {
  canAccess(user: AuthenticatedUser, plantId: string): boolean {
    return user.plantIds === null || user.plantIds.includes(plantId);
  }

  /** Throws 403 when the caller explicitly asks for a plant outside their scope. */
  assertAccess(user: AuthenticatedUser, plantId: string): void {
    if (!this.canAccess(user, plantId)) throw Errors.forbidden('You are not assigned to this plant');
  }

  /**
   * Prisma filter on a `plantId` column. Combines the caller's scope with an optional requested plant.
   * Returns `undefined` when unrestricted.
   */
  scope(user: AuthenticatedUser, requestedPlantId?: string): string | { in: string[] } | undefined {
    if (requestedPlantId) {
      this.assertAccess(user, requestedPlantId);
      return requestedPlantId;
    }
    return user.plantIds === null ? undefined : { in: user.plantIds };
  }
}
