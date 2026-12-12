'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ConnectionTestDto } from '@industrix/contracts';
import { DataTable } from '@/components/ui/data-table';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { StatusBadge } from '@/components/ui/status-badge';
import { useRealtimeEvent } from '@/hooks/use-realtime';
import { api } from '@/lib/api';
import { ApiError } from '@/lib/api-error';
import { formatDateTime } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { formatMs, runDurationMs } from './run-state';

export const HISTORY_LIMIT = 10;

/** Recent connection tests of a saved device, newest first. Clicking a run opens it. */
export function ConnectionTestHistory({ deviceId, onOpen }: { deviceId: string; onOpen: (test: ConnectionTestDto) => void }) {
  const qc = useQueryClient();
  const params = { deviceId, limit: HISTORY_LIMIT };
  const q = useQuery({
    queryKey: qk.connectionTests.list(params),
    queryFn: ({ signal }) => api.get<ConnectionTestDto[]>('/connection-tests', params, signal),
  });
  useRealtimeEvent('connection-test:update', (e) => {
    if (e.device?.id === deviceId) void qc.invalidateQueries({ queryKey: qk.connectionTests.list(params) });
  });

  if (q.isError) {
    if (q.error instanceof ApiError && q.error.status === 403) {
      return <EmptyState title="Not available" description="Your role cannot view connection tests." className="py-8" />;
    }
    return <ErrorState error={q.error} onRetry={() => void q.refetch()} title="Could not load connection tests" className="py-8" />;
  }
  return (
    <DataTable
      caption="Recent connection tests"
      rows={q.data}
      loading={q.isLoading}
      rowKey={(t) => t.id}
      onRowClick={onOpen}
      empty={<EmptyState title="No connection tests yet" description="Tests run through the device's agent and check that it can reach the equipment." className="py-8" />}
      columns={[
        { key: 'status', header: 'Result', cell: (t) => <StatusBadge kind="diagnostic" value={t.status} /> },
        { key: 'at', header: 'Requested', cell: (t) => <span className="tabular whitespace-nowrap">{formatDateTime(t.requestedAt)}</span> },
        { key: 'target', header: 'Reads', className: 'max-w-64 truncate', cell: (t) => <span title={t.target} className="font-mono text-sm">{t.target}</span> },
        { key: 'by', header: 'By', cell: (t) => t.requestedBy?.fullName ?? '—' },
        {
          key: 'duration',
          header: 'Duration',
          align: 'right',
          cell: (t) => {
            const ms = runDurationMs(t);
            return ms === null ? '—' : formatMs(ms);
          },
        },
        {
          key: 'detail',
          header: 'Details',
          className: 'max-w-80 truncate',
          cell: (t) => (t.error ? <span className="font-mono text-sm">{t.error.code}</span> : <span className="text-text-muted">{t.summary ?? '—'}</span>),
        },
      ]}
    />
  );
}
