import { HISTORY_TARGET_POINTS } from '@industrix/contracts';

const NICE_BUCKETS_SECONDS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200, 86_400];

/** Smallest "nice" bucket that keeps a series at or below the target number of points. */
export function chooseBucketSeconds(rangeMs: number, targetPoints = HISTORY_TARGET_POINTS): number {
  const ideal = rangeMs / 1000 / targetPoints;
  return NICE_BUCKETS_SECONDS.find((b) => b >= ideal) ?? NICE_BUCKETS_SECONDS[NICE_BUCKETS_SECONDS.length - 1]!;
}

/**
 * Raw samples are returned when explicitly requested or when the range holds few enough samples at the
 * fastest polling interval (at most twice the target point count); otherwise min/avg/max buckets.
 */
export function chooseMode(
  resolution: 'auto' | 'raw',
  rangeMs: number,
  fastestPollingMs: number,
): { mode: 'raw' | 'aggregate'; bucketSeconds: number | null } {
  if (resolution === 'raw') return { mode: 'raw', bucketSeconds: null };
  const expectedSamples = rangeMs / Math.max(1, fastestPollingMs);
  if (expectedSamples <= HISTORY_TARGET_POINTS * 2) return { mode: 'raw', bucketSeconds: null };
  return { mode: 'aggregate', bucketSeconds: chooseBucketSeconds(rangeMs) };
}
