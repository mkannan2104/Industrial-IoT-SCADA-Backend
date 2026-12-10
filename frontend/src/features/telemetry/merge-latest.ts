import { evaluateLimits, type LatestReadingDto, type LimitState, type LiveReading } from '@industrix/contracts';
import { liveState, type LiveState } from '@/lib/staleness';

export interface LatestView {
  reading: LatestReadingDto;
  value: number | null;
  quality: LatestReadingDto['quality'];
  ts: string | null;
  state: LiveState;
  limit: LimitState | null;
}

/** Combines the REST snapshot with the newest socket reading (whichever is newer) and derives display state. */
export function mergeLatest(reading: LatestReadingDto, live: LiveReading | undefined, now: number): LatestView {
  const useLive = !!live && (!reading.ts || live.ts > reading.ts);
  const value = useLive ? live.value : reading.value;
  const ts = useLive ? live.ts : reading.ts;
  const quality = useLive ? live.quality : reading.quality;
  const state = liveState({ ts, staleAfterMs: reading.staleAfterMs, deviceStatus: reading.device.status, now });
  const limit = value === null || reading.dataType === 'BOOLEAN' ? null : evaluateLimits(value, reading);
  return { reading, value, quality, ts, state, limit };
}
