import type { ConnectivityStatus } from '@industrix/contracts';

export type LiveState = 'LIVE' | 'STALE' | 'NO_DATA';

/**
 * A value is LIVE when it is younger than the tag's stale threshold and its device is online.
 * Anything older, or from a device that is not online, is STALE: it may no longer reflect the process.
 */
export function liveState(input: {
  ts: string | null | undefined;
  staleAfterMs: number;
  deviceStatus?: ConnectivityStatus;
  now?: number;
}): LiveState {
  if (!input.ts) return 'NO_DATA';
  const age = (input.now ?? Date.now()) - new Date(input.ts).getTime();
  if (input.deviceStatus && input.deviceStatus !== 'ONLINE') return 'STALE';
  return age > input.staleAfterMs ? 'STALE' : 'LIVE';
}
