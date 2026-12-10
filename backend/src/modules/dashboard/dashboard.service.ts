import { Injectable } from '@nestjs/common';
import type { ConnectivityStatus, DashboardSummaryDto, PlantSummary, StatusCounts } from '@industrix/contracts';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { PlantAccessService } from '../access/plant-access.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';

const emptyCounts = (): StatusCounts => ({ total: 0, online: 0, offline: 0, unknown: 0 });

function addCount(c: StatusCounts, status: ConnectivityStatus, n: number): void {
  c.total += n;
  if (status === 'ONLINE') c.online += n;
  else if (status === 'OFFLINE') c.offline += n;
  else c.unknown += n;
}

/** All figures come from the database; nothing is estimated or synthesised. Inactive entities are excluded. */
@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PlantAccessService,
  ) {}

  async plantSummaries(plantIds: string[] | undefined): Promise<Map<string, PlantSummary>> {
    const plantFilter = plantIds ? { in: plantIds } : undefined;
    const [gateways, devices, tags] = await Promise.all([
      this.prisma.gateway.groupBy({ by: ['plantId', 'status'], where: { isActive: true, plantId: plantFilter }, _count: { _all: true } }),
      this.prisma.device.groupBy({ by: ['plantId', 'status'], where: { isActive: true, plantId: plantFilter }, _count: { _all: true } }),
      this.prisma.tag.groupBy({ by: ['plantId'], where: { isActive: true, device: { isActive: true }, plantId: plantFilter }, _count: { _all: true } }),
    ]);
    const generatedAt = new Date().toISOString();
    const result = new Map<string, PlantSummary>();
    const get = (plantId: string) => {
      let s = result.get(plantId);
      if (!s) {
        s = { plantId, gateways: emptyCounts(), devices: emptyCounts(), activeTags: 0, generatedAt };
        result.set(plantId, s);
      }
      return s;
    };
    for (const id of plantIds ?? []) get(id);
    for (const g of gateways) addCount(get(g.plantId).gateways, g.status, g._count._all);
    for (const d of devices) addCount(get(d.plantId).devices, d.status, d._count._all);
    for (const t of tags) get(t.plantId).activeTags = t._count._all;
    return result;
  }

  async plantSummary(plantId: string): Promise<PlantSummary> {
    return (await this.plantSummaries([plantId])).get(plantId)!;
  }

  async summary(user: AuthenticatedUser, plantId?: string): Promise<DashboardSummaryDto> {
    const scope = this.access.scope(user, plantId);
    const plants = await this.prisma.plant.findMany({
      where: { id: scope },
      select: { id: true, code: true, name: true, isActive: true },
      orderBy: { name: 'asc' },
    });
    const activePlants = plants.filter((p) => p.isActive);
    const summaries = await this.plantSummaries(activePlants.map((p) => p.id));

    const gateways = emptyCounts();
    const devices = emptyCounts();
    let activeTags = 0;
    for (const s of summaries.values()) {
      for (const k of ['total', 'online', 'offline', 'unknown'] as const) {
        gateways[k] += s.gateways[k];
        devices[k] += s.devices[k];
      }
      activeTags += s.activeTags;
    }

    const ids = activePlants.map((p) => p.id);
    const since = new Date(Date.now() - 3_600_000);
    const [readings] = ids.length
      ? await this.prisma.$queryRaw<{ count: bigint; last: Date | null }[]>`
          SELECT count(*) AS count, max(r.time) AS last
            FROM telemetry_readings r
            JOIN tags t ON t.id = r.tag_id
           WHERE r.time >= ${since.toISOString()}::timestamptz AND t.plant_id = ANY(${ids}::uuid[])`
      : [{ count: 0n, last: null }];
    const lastReading = ids.length
      ? await this.prisma.tagLatestValue.aggregate({ _max: { time: true }, where: { tag: { plantId: { in: ids } } } })
      : null;

    const events = await this.prisma.connectivityEvent.findMany({
      where: { plantId: { in: ids } },
      orderBy: { occurredAt: 'desc' },
      take: 10,
    });
    const gatewayNames = new Map(
      (await this.prisma.gateway.findMany({ where: { id: { in: events.map((e) => e.gatewayId) } }, select: { id: true, code: true, name: true } })).map((g) => [g.id, g]),
    );
    const deviceNames = new Map(
      (
        await this.prisma.device.findMany({
          where: { id: { in: events.flatMap((e) => (e.deviceId ? [e.deviceId] : [])) } },
          select: { id: true, code: true, name: true },
        })
      ).map((d) => [d.id, d]),
    );

    return {
      plants: { total: plants.length, active: activePlants.length },
      gateways,
      devices,
      activeTags,
      readingsLastHour: Number(readings?.count ?? 0),
      lastReadingAt: lastReading?._max.time?.toISOString() ?? null,
      perPlant: activePlants.map((p) => ({ ...summaries.get(p.id)!, code: p.code, name: p.name })),
      recentConnectivityEvents: events.map((e) => {
        const named = e.deviceId ? deviceNames.get(e.deviceId) : gatewayNames.get(e.gatewayId);
        return {
          id: e.id,
          entityType: e.entityType,
          entityId: e.deviceId ?? e.gatewayId,
          fromStatus: e.fromStatus,
          toStatus: e.toStatus,
          reason: e.reason,
          occurredAt: e.occurredAt.toISOString(),
          plantId: e.plantId,
          code: named?.code ?? '',
          name: named?.name ?? '',
        };
      }),
      generatedAt: new Date().toISOString(),
    };
  }
}
