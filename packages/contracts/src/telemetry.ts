import { z } from 'zod';
import type { ConnectivityStatus, DataQuality, TagDataType } from './enums.js';

export const MAX_HISTORY_TAGS = 8;
export const MAX_HISTORY_RANGE_DAYS = 31;
/** Target number of points per series returned by the history endpoint. */
export const HISTORY_TARGET_POINTS = 600;

const csvUuids = z
  .string()
  .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
  .pipe(z.array(z.uuid()).min(1, 'Select at least one tag').max(MAX_HISTORY_TAGS, `At most ${MAX_HISTORY_TAGS} tags`));

export const historyQuerySchema = z
  .object({
    tagIds: csvUuids,
    from: z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
    to: z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
    /** auto: raw points for short ranges, time-bucketed min/avg/max otherwise. */
    resolution: z.enum(['auto', 'raw']).default('auto'),
  })
  .refine((q) => q.from < q.to, { path: ['to'], message: '"to" must be after "from"' })
  .refine((q) => q.to.getTime() - q.from.getTime() <= MAX_HISTORY_RANGE_DAYS * 86_400_000, {
    path: ['from'],
    message: `Range must be at most ${MAX_HISTORY_RANGE_DAYS} days`,
  });
export type HistoryQuery = z.infer<typeof historyQuerySchema>;

export const latestQuerySchema = z.object({
  plantId: z.uuid().optional(),
  deviceId: z.uuid().optional(),
  gatewayId: z.uuid().optional(),
});
export type LatestQuery = z.infer<typeof latestQuerySchema>;

export interface HistoryPoint {
  /** Bucket start or sample time (UTC ISO). */
  t: string;
  /** Sample value, or bucket average. */
  v: number;
  min?: number;
  max?: number;
  count?: number;
  /** Raw samples only. */
  q?: DataQuality;
}

export interface HistorySeries {
  tagId: string;
  key: string;
  name: string;
  unit: string | null;
  dataType: TagDataType;
  points: HistoryPoint[];
  /** True when the raw query hit the row cap. */
  truncated: boolean;
}

export interface HistoryResponse {
  from: string;
  to: string;
  mode: 'raw' | 'aggregate';
  bucketSeconds: number | null;
  series: HistorySeries[];
}

export interface LatestReadingDto {
  tagId: string;
  key: string;
  name: string;
  unit: string | null;
  dataType: TagDataType;
  decimals: number | null;
  warnLow: number | null;
  warnHigh: number | null;
  alarmLow: number | null;
  alarmHigh: number | null;
  staleAfterMs: number;
  device: { id: string; code: string; name: string; status: ConnectivityStatus };
  gatewayId: string;
  plantId: string;
  /** Null when the tag has never reported. */
  value: number | null;
  quality: DataQuality | null;
  ts: string | null;
  receivedAt: string | null;
}

export type RejectionReason =
  | 'UNKNOWN_TAG'
  | 'INACTIVE_TAG'
  | 'TYPE_MISMATCH'
  | 'OUT_OF_RANGE'
  | 'TIMESTAMP_TOO_OLD'
  | 'TIMESTAMP_IN_FUTURE'
  | 'DUPLICATE_IN_MESSAGE';

export interface IngestResult {
  accepted: number;
  duplicates: number;
  rejected: { tag: string; reason: RejectionReason }[];
}

export interface IngestionStatsDto {
  startedAt: string;
  broker: { connected: boolean; lastConnectedAt: string | null; lastError: string | null; reconnects: number };
  messages: { received: number; processed: number; rejected: number; retried: number };
  readings: { accepted: number; duplicates: number; rejected: number };
  rejectionsByReason: Record<string, number>;
  lastMessageAt: string | null;
}
