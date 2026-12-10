import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { AuthenticatedUser } from './authenticated-user.js';

/**
 * Resolves the current principal from the database on every request/socket connection, so that
 * deactivation, role changes and plant re-assignments take effect immediately (not at token expiry).
 */
@Injectable()
export class PrincipalService {
  constructor(private readonly prisma: PrismaService) {}

  async load(userId: string): Promise<AuthenticatedUser | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        isActive: true,
        plantAssignments: { select: { plantId: true }, where: { plant: { isActive: true } } },
      },
    });
    if (!user || !user.isActive) return null;
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      plantIds: user.role === 'ADMIN' ? null : user.plantAssignments.map((a) => a.plantId),
    };
  }
}
