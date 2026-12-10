import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { ConnectivityEventDto, Paginated } from '@industrix/contracts';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { pageArgs, paginated } from '../../common/http/pagination.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { PlantAccessService } from '../access/plant-access.service.js';

const querySchema = z.object({
  plantId: z.uuid().optional(),
  gatewayId: z.uuid().optional(),
  deviceId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
type Query = z.infer<typeof querySchema>;

@ApiTags('Device health')
@ApiBearerAuth()
@Controller({ path: 'connectivity-events', version: '1' })
export class ConnectivityController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PlantAccessService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Online/offline transitions of gateways and devices, newest first' })
  async list(@CurrentUser() user: AuthenticatedUser, @Query({ schema: querySchema }) q: Query): Promise<Paginated<ConnectivityEventDto>> {
    const where = {
      plantId: this.access.scope(user, q.plantId),
      gatewayId: q.gatewayId,
      deviceId: q.deviceId,
      ...(q.gatewayId && !q.deviceId ? { entityType: 'GATEWAY' as const } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.connectivityEvent.findMany({ where, orderBy: { occurredAt: 'desc' }, ...pageArgs(q) }),
      this.prisma.connectivityEvent.count({ where }),
    ]);
    return paginated(
      rows.map((r) => ({
        id: r.id,
        entityType: r.entityType,
        entityId: r.deviceId ?? r.gatewayId,
        fromStatus: r.fromStatus,
        toStatus: r.toStatus,
        reason: r.reason,
        occurredAt: r.occurredAt.toISOString(),
      })),
      total,
      q,
    );
  }
}
