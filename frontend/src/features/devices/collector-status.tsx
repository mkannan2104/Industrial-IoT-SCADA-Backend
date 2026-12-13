'use client';

import { useQuery } from '@tanstack/react-query';
import type { CollectorStatusDto } from '@industrix/contracts';
import { Badge } from '@/components/ui/status-badge';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/api-error';
import { formatDateTime } from '@/lib/format';
import { qk } from '@/lib/query-keys';

export const COLLECTOR_STATUS_INTERVAL_MS = 15_000;

/** What the platform last heard from its collector, refreshed every 15 s. */
export function useCollectorStatus() {
  return useQuery({
    queryKey: qk.collector.status,
    queryFn: ({ signal }) => api.get<CollectorStatusDto>('/collector/status', undefined, signal),
    refetchInterval: COLLECTOR_STATUS_INTERVAL_MS,
  });
}

const STATES: Record<CollectorStatusDto['state'], { tone: 'online' | 'offline' | 'unknown'; label: string }> = {
  online: { tone: 'online', label: 'Online' },
  offline: { tone: 'offline', label: 'Offline' },
  unknown: { tone: 'unknown', label: 'Unknown' },
};

export const COLLECTOR_OFFLINE_HINT = 'Devices with platform collection are not read and cannot be tested. Start it with docker compose up -d collector.';

/**
 * "Platform collector: Online / Offline / Unknown". The collector is the service that connects to equipment of
 * devices with platform collection; when it is offline a short hint says how to start it.
 */
export function CollectorStatusBadge({ showHint = true }: { showHint?: boolean }) {
  const q = useCollectorStatus();
  let badge;
  let hint: string | null = null;
  if (q.data) {
    const s = STATES[q.data.state];
    const details = [q.data.since ? `since ${formatDateTime(q.data.since)}` : null, q.data.version ? `version ${q.data.version}` : null].filter(Boolean).join(' · ');
    badge = (
      <span title={details || undefined}>
        <Badge tone={s.tone}>Platform collector: {s.label}</Badge>
      </span>
    );
    if (q.data.state === 'offline') hint = COLLECTOR_OFFLINE_HINT;
  } else if (q.isError) {
    badge = (
      <span title={errorMessage(q.error)}>
        <Badge tone="unknown">Platform collector: status unavailable</Badge>
      </span>
    );
  } else {
    badge = <Badge tone="unknown" dot={false}>Platform collector: checking…</Badge>;
  }
  return (
    <span role="status" className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {badge}
      {showHint && hint && <span className="text-sm text-text-muted">{hint}</span>}
    </span>
  );
}
