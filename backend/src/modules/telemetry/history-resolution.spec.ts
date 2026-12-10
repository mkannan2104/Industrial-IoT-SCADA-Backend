import { describe, expect, it } from 'vitest';
import { chooseBucketSeconds, chooseMode } from './history-resolution.js';

const HOUR = 3_600_000;

describe('history resolution', () => {
  it('picks the smallest nice bucket that keeps ~600 points', () => {
    expect(chooseBucketSeconds(HOUR)).toBe(10);
    expect(chooseBucketSeconds(24 * HOUR)).toBe(300);
    expect(chooseBucketSeconds(31 * 24 * HOUR)).toBe(7200);
  });

  it('returns raw samples when bucketing would not reduce data', () => {
    expect(chooseMode('auto', 15 * 60_000, 1000)).toEqual({ mode: 'raw', bucketSeconds: null });
    expect(chooseMode('auto', 24 * HOUR, 1000)).toEqual({ mode: 'aggregate', bucketSeconds: 300 });
    expect(chooseMode('raw', 24 * HOUR, 1000)).toEqual({ mode: 'raw', bucketSeconds: null });
    // A slow tag (1 min polling) over a day has only 1440 samples: still aggregated (> 1200).
    expect(chooseMode('auto', 24 * HOUR, 60_000).mode).toBe('aggregate');
    expect(chooseMode('auto', 12 * HOUR, 60_000).mode).toBe('raw');
  });
});
