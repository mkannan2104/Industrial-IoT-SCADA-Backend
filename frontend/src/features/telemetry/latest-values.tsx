'use client';

import { cn } from '@/lib/cn';
import { StatusBadge, Badge } from '@/components/ui/status-badge';
import { Tooltip } from '@/components/ui/tooltip';
import { useNow } from '@/hooks/use-now';
import { useLiveVersion } from '@/hooks/use-realtime';
import { formatDateTime, formatRelative, formatValue } from '@/lib/format';
import { liveTelemetry } from '@/lib/live-store';
import type { LatestReadingDto, LimitState } from '@industrix/contracts';
import { mergeLatest } from './merge-latest';

const limitText: Record<LimitState, string> = {
  NORMAL: 'text-text',
  WARN_LOW: 'text-warn',
  WARN_HIGH: 'text-warn',
  ALARM_LOW: 'text-alarm',
  ALARM_HIGH: 'text-alarm',
};

const qualityTone = { GOOD: 'online', UNCERTAIN: 'warn', BAD: 'offline' } as const;

/** Grid of latest values with live/stale/no-data state, quality, timestamp and threshold colouring. */
export function LatestValuesGrid({ readings, showDevice = false }: { readings: LatestReadingDto[]; showDevice?: boolean }) {
  useLiveVersion();
  const now = useNow();
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Latest values">
      {readings.map((r) => {
        const v = mergeLatest(r, liveTelemetry.getLatest(r.tagId), now);
        const dim = v.state !== 'LIVE';
        return (
          <li key={r.tagId} className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3.5 shadow-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-base font-medium text-text" title={r.name}>{r.name}</p>
                <p className="truncate font-mono text-xs text-text-subtle">{showDevice ? `${r.device.code} · ` : ''}{r.key}</p>
              </div>
              <StatusBadge kind="live" value={v.state} />
            </div>
            <p className={cn('tabular text-2xl font-semibold', v.limit ? limitText[v.limit] : 'text-text', dim && 'opacity-60')} aria-live="polite">
              {formatValue(v.value, r)}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 text-sm text-text-muted">
              {v.limit && v.limit !== 'NORMAL' && <StatusBadge kind="limit" value={v.limit} />}
              {v.quality && <Badge tone={qualityTone[v.quality]} dot={false}>{v.quality.toLowerCase()}</Badge>}
              {v.ts ? (
                <Tooltip content={formatDateTime(v.ts)}>
                  <span className="tabular">{formatRelative(v.ts, now)}</span>
                </Tooltip>
              ) : (
                <span>never reported</span>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
