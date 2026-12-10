import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { DataQuality } from '../../generated/prisma/client.js';
import type { ValidatedReading } from './reading-validator.js';

export interface InsertedReading {
  tagId: string;
  time: Date;
  value: number;
  quality: DataQuality;
}

@Injectable()
export class TelemetryRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Inserts readings idempotently in one transaction and advances the per-tag latest value.
   * Returns only the rows that were actually inserted: redelivered readings conflict on
   * (tag_id, time) and are skipped.
   */
  async insertReadings(readings: ValidatedReading[], receivedAt: Date): Promise<InsertedReading[]> {
    if (readings.length === 0) return [];
    return this.prisma.$transaction(async (tx) => {
      const inserted = await tx.telemetryReading.createManyAndReturn({
        data: readings.map((r) => ({ tagId: r.tagId, time: r.time, value: r.value, quality: r.quality, receivedAt })),
        skipDuplicates: true,
        select: { tagId: true, time: true, value: true, quality: true },
      });
      if (inserted.length === 0) return inserted;

      // One row per tag (the newest) so the upsert never touches the same row twice.
      const newest = new Map<string, InsertedReading>();
      for (const r of inserted) {
        const cur = newest.get(r.tagId);
        if (!cur || r.time > cur.time) newest.set(r.tagId, r);
      }
      const rows = [...newest.values()];
      await tx.$executeRaw`
        INSERT INTO tag_latest_values (tag_id, time, value, quality, received_at)
        SELECT t.tag_id, t.time, t.value, t.quality::"DataQuality", ${receivedAt.toISOString()}::timestamptz
          FROM unnest(${rows.map((r) => r.tagId)}::uuid[],
                      ${rows.map((r) => r.time.toISOString())}::timestamptz[],
                      ${rows.map((r) => r.value)}::float8[],
                      ${rows.map((r) => r.quality)}::text[]) AS t(tag_id, time, value, quality)
        ON CONFLICT (tag_id) DO UPDATE
           SET time = EXCLUDED.time, value = EXCLUDED.value, quality = EXCLUDED.quality, received_at = EXCLUDED.received_at
         WHERE tag_latest_values.time < EXCLUDED.time`;
      return inserted;
    });
  }
}
