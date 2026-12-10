'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { ConnectivityEventDto, Paginated } from '@industrix/contracts';
import { DataTable } from '@/components/ui/data-table';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { StatusBadge } from '@/components/ui/status-badge';
import { TablePagination } from '@/components/ui/table-pagination';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { qk } from '@/lib/query-keys';

/** Online/offline history of a gateway or device (or a whole plant). */
export function ConnectivityEvents({ filter }: { filter: { plantId?: string; gatewayId?: string; deviceId?: string } }) {
  const [page, setPage] = useState(1);
  const params = { ...filter, page, pageSize: 10 };
  const q = useQuery({
    queryKey: qk.connectivity(params),
    queryFn: ({ signal }) => api.request<Paginated<ConnectivityEventDto>>('/connectivity-events', { query: params, signal }),
    placeholderData: keepPreviousData,
  });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <>
      <DataTable
        caption="Connectivity events"
        rows={q.data?.data}
        loading={q.isLoading}
        rowKey={(r) => r.id}
        empty={<EmptyState title="No connectivity changes recorded" description="Transitions appear once the gateway starts reporting." />}
        columns={[
          { key: 'time', header: 'Time', cell: (r) => <span className="tabular">{formatDateTime(r.occurredAt)}</span> },
          { key: 'entity', header: 'Entity', cell: (r) => (r.entityType === 'GATEWAY' ? 'Gateway' : 'Device') },
          { key: 'from', header: 'From', cell: (r) => <StatusBadge kind="connectivity" value={r.fromStatus} /> },
          { key: 'to', header: 'To', cell: (r) => <StatusBadge kind="connectivity" value={r.toStatus} /> },
          { key: 'reason', header: 'Reason', cell: (r) => <span className="font-mono text-sm text-text-muted">{r.reason}</span> },
        ]}
      />
      <TablePagination meta={q.data?.meta} onPageChange={setPage} />
    </>
  );
}
