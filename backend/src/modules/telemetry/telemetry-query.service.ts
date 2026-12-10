import { Injectable } from '@nestjs/common';
import { staleAfterMs } from '@industrix/contracts';
import type { HistoryQuery, HistoryResponse, HistorySeries, LatestQuery, LatestReadingDto } from '@industrix/contracts';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { Errors } from '../../common/http/app-exception.js';
import { iso } from '../../common/http/pagination.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PlantAccessService } from '../access/plant-access.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { chooseMode } from './history-resolution.js';

/** Per-series cap for raw queries; the newest samples are kept when it is hit. */
export const RAW_POINT_LIMIT = 10_000;
const LATEST_TAG_LIMIT = 2_000;

@Injectable()
export class TelemetryQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PlantAccessService,
  ) {}

  async latest(user: AuthenticatedUser, q: LatestQuery): Promise<LatestReadingDto[]> {
    const where: Prisma.TagWhereInput = {
      plantId: this.access.scope(user, q.plantId),
      deviceId: q.deviceId,
      device: { isActive: true, ...(q.gatewayId ? { gatewayId: q.gatewayId } : {}) },
      isActive: true,
    };
    const tags = await this.prisma.tag.findMany({
      where,
      include: { latest: true, device: { select: { id: true, code: true, name: true, status: true, gatewayId: true } } },
      orderBy: [{ device: { code: 'asc' } }, { key: 'asc' }],
      take: LATEST_TAG_LIMIT,
    });
    return tags.map((t) => ({
      tagId: t.id,
      key: t.key,
      name: t.name,
      unit: t.unit,
      dataType: t.dataType,
      decimals: t.decimals,
      warnLow: t.warnLow,
      warnHigh: t.warnHigh,
      alarmLow: t.alarmLow,
      alarmHigh: t.alarmHigh,
      staleAfterMs: staleAfterMs(t.pollingIntervalMs),
      device: { id: t.device.id, code: t.device.code, name: t.device.name, status: t.device.status },
      gatewayId: t.device.gatewayId,
      plantId: t.plantId,
      value: t.latest?.value ?? null,
      quality: t.latest?.quality ?? null,
      ts: iso(t.latest?.time),
      receivedAt: iso(t.latest?.receivedAt),
    }));
  }

  async history(user: AuthenticatedUser, q: HistoryQuery): Promise<HistoryResponse> {
    const tags = await this.prisma.tag.findMany({ where: { id: { in: q.tagIds }, plantId: this.access.scope(user) } });
    if (tags.length !== new Set(q.tagIds).size) throw Errors.notFound('One or more tags');

    const rangeMs = q.to.getTime() - q.from.getTime();
    const fastest = Math.min(...tags.map((t) => t.pollingIntervalMs));
    const { mode, bucketSeconds } = chooseMode(q.resolution, rangeMs, fastest);
    const ordered = q.tagIds.map((id) => tags.find((t) => t.id === id)!).filter(Boolean);

    const series: HistorySeries[] = await Promise.all(
      ordered.map(async (tag) => {
        const base = { tagId: tag.id, key: tag.key, name: tag.name, unit: tag.unit, dataType: tag.dataType };
        if (mode === 'raw') {
          const rows = await this.prisma.telemetryReading.findMany({
            where: { tagId: tag.id, time: { gte: q.from, lt: q.to } },
            orderBy: { time: 'desc' },
            take: RAW_POINT_LIMIT + 1,
            select: { time: true, value: true, quality: true },
          });
          const truncated = rows.length > RAW_POINT_LIMIT;
          const points = rows
            .slice(0, RAW_POINT_LIMIT)
            .toReversed()
            .map((r) => ({ t: r.time.toISOString(), v: r.value, q: r.quality }));
          return { ...base, points, truncated };
        }
        // date_bin is plain PostgreSQL (14+), so the query is identical with or without TimescaleDB.
        const rows = await this.prisma.$queryRaw<{ bucket: Date; avg: number; min: number; max: number; count: bigint }[]>`
          SELECT date_bin(make_interval(secs => ${bucketSeconds}::int), time, TIMESTAMPTZ '2000-01-01 00:00:00+00') AS bucket,
                 avg(value)::float8 AS avg, min(value) AS min, max(value) AS max, count(*) AS count
            FROM telemetry_readings
           WHERE tag_id = ${tag.id}::uuid AND time >= ${q.from.toISOString()}::timestamptz AND time < ${q.to.toISOString()}::timestamptz
           GROUP BY bucket
           ORDER BY bucket`;
        return {
          ...base,
          points: rows.map((r) => ({ t: r.bucket.toISOString(), v: r.avg, min: r.min, max: r.max, count: Number(r.count) })),
          truncated: false,
        };
      }),
    );
    return { from: q.from.toISOString(), to: q.to.toISOString(), mode, bucketSeconds, series };
  }
}

