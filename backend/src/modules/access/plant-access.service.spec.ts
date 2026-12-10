import { describe, expect, it } from 'vitest';
import { AppException } from '../../common/http/app-exception.js';
import { PlantAccessService } from './plant-access.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';

const admin: AuthenticatedUser = { id: 'a', email: 'a@x.io', fullName: 'A', role: 'ADMIN', plantIds: null };
const operator: AuthenticatedUser = { id: 'o', email: 'o@x.io', fullName: 'O', role: 'OPERATOR', plantIds: ['p1'] };

describe('PlantAccessService', () => {
  const access = new PlantAccessService();

  it('gives administrators unrestricted scope', () => {
    expect(access.scope(admin)).toBeUndefined();
    expect(access.scope(admin, 'p9')).toBe('p9');
  });

  it('restricts operators to assigned plants', () => {
    expect(access.scope(operator)).toEqual({ in: ['p1'] });
    expect(access.scope(operator, 'p1')).toBe('p1');
    expect(access.canAccess(operator, 'p2')).toBe(false);
  });

  it('rejects explicit requests for other plants with 403', () => {
    try {
      access.scope(operator, 'p2');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AppException);
      expect((err as AppException).getStatus()).toBe(403);
    }
  });
});
