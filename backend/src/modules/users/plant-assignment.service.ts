import { Injectable } from '@nestjs/common';
import { Errors } from '../../common/http/app-exception.js';
import type { Prisma } from '../../generated/prisma/client.js';

/** Single owner of the operator ↔ plant assignment relation (used from both the user and plant side). */
@Injectable()
export class PlantAssignmentService {
  async replaceForUser(tx: Prisma.TransactionClient, userId: string, plantIds: string[]): Promise<{ added: string[]; removed: string[] }> {
    const unique = [...new Set(plantIds)];
    const found = await tx.plant.count({ where: { id: { in: unique } } });
    if (found !== unique.length) throw Errors.validation('One or more plants do not exist', [{ path: 'plantIds', message: 'Unknown plant' }]);
    const current = (await tx.plantAssignment.findMany({ where: { userId }, select: { plantId: true } })).map((a) => a.plantId);
    const added = unique.filter((p) => !current.includes(p));
    const removed = current.filter((p) => !unique.includes(p));
    await tx.plantAssignment.deleteMany({ where: { userId, plantId: { in: removed } } });
    await tx.plantAssignment.createMany({ data: added.map((plantId) => ({ userId, plantId })), skipDuplicates: true });
    return { added, removed };
  }

  async replaceForPlant(tx: Prisma.TransactionClient, plantId: string, userIds: string[]): Promise<{ added: string[]; removed: string[] }> {
    const unique = [...new Set(userIds)];
    const operators = await tx.user.count({ where: { id: { in: unique }, role: 'OPERATOR' } });
    if (operators !== unique.length) {
      throw Errors.validation('Only existing operators can be assigned to a plant', [{ path: 'userIds', message: 'Unknown user or not an operator' }]);
    }
    const current = (await tx.plantAssignment.findMany({ where: { plantId }, select: { userId: true } })).map((a) => a.userId);
    const added = unique.filter((u) => !current.includes(u));
    const removed = current.filter((u) => !unique.includes(u));
    await tx.plantAssignment.deleteMany({ where: { plantId, userId: { in: removed } } });
    await tx.plantAssignment.createMany({ data: added.map((userId) => ({ userId, plantId })), skipDuplicates: true });
    return { added, removed };
  }
}
