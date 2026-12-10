'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { DeviceDto, GatewayDto, TagDto } from '@industrix/contracts';
import { DataTable } from '@/components/ui/data-table';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { StatusBadge } from '@/components/ui/status-badge';
import { TablePagination } from '@/components/ui/table-pagination';
import { api } from '@/lib/api';
import { qk } from '@/lib/query-keys';
import { LastSeen } from './last-seen';
import { DEVICE_TYPE_LABELS, PROTOCOL_LABELS } from './labels';

/** Gateways of a plant, used on the plant detail page. */
export function GatewaysTable({ filter, emptyText }: { filter: { plantId?: string }; emptyText: string }) {
  const router = useRouter();
  const [page, setPage] = useState(1);
  const params = { ...filter, page, pageSize: 20, sortBy: 'code' };
  const q = useQuery({ queryKey: qk.gateways.list(params), queryFn: ({ signal }) => api.list<GatewayDto>('/gateways', params, signal), placeholderData: keepPreviousData });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <>
      <DataTable
        caption="Gateways"
        rows={q.data?.data}
        loading={q.isLoading}
        rowKey={(g) => g.id}
        onRowClick={(g) => router.push(`/gateways/${g.id}`)}
        empty={<EmptyState title="No gateways" description={emptyText} />}
        columns={[
          { key: 'code', header: 'Code', cell: (g) => <span className="font-mono text-sm">{g.code}</span> },
          { key: 'name', header: 'Name', cell: (g) => g.name },
          { key: 'status', header: 'Connectivity', cell: (g) => <StatusBadge kind="connectivity" value={g.status} /> },
          { key: 'seen', header: 'Last seen', cell: (g) => <LastSeen at={g.lastSeenAt} /> },
          { key: 'devices', header: 'Devices', align: 'right', cell: (g) => g.deviceCount },
          { key: 'active', header: 'State', cell: (g) => <StatusBadge kind="active" value={g.isActive} /> },
        ]}
      />
      <TablePagination meta={q.data?.meta} onPageChange={setPage} />
    </>
  );
}

/** Devices of a plant or gateway. */
export function DevicesTable({ filter, emptyText }: { filter: { plantId?: string; gatewayId?: string }; emptyText: string }) {
  const router = useRouter();
  const [page, setPage] = useState(1);
  const params = { ...filter, page, pageSize: 20, sortBy: 'code' };
  const q = useQuery({ queryKey: qk.devices.list(params), queryFn: ({ signal }) => api.list<DeviceDto>('/devices', params, signal), placeholderData: keepPreviousData });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <>
      <DataTable
        caption="Devices"
        rows={q.data?.data}
        loading={q.isLoading}
        rowKey={(d) => d.id}
        onRowClick={(d) => router.push(`/devices/${d.id}`)}
        empty={<EmptyState title="No devices" description={emptyText} />}
        columns={[
          { key: 'code', header: 'Code', cell: (d) => <span className="font-mono text-sm">{d.code}</span> },
          { key: 'name', header: 'Name', cell: (d) => d.name },
          { key: 'type', header: 'Type', cell: (d) => DEVICE_TYPE_LABELS[d.type] },
          { key: 'protocol', header: 'Protocol', cell: (d) => PROTOCOL_LABELS[d.protocol] },
          { key: 'status', header: 'Connectivity', cell: (d) => <StatusBadge kind="connectivity" value={d.status} /> },
          { key: 'seen', header: 'Last seen', cell: (d) => <LastSeen at={d.lastSeenAt} /> },
          { key: 'tags', header: 'Tags', align: 'right', cell: (d) => d.tagCount },
          { key: 'active', header: 'State', cell: (d) => <StatusBadge kind="active" value={d.isActive} /> },
        ]}
      />
      <TablePagination meta={q.data?.meta} onPageChange={setPage} />
    </>
  );
}

export function tagLimitsSummary(t: Pick<TagDto, 'alarmLow' | 'warnLow' | 'warnHigh' | 'alarmHigh'>): string {
  const parts = [
    t.alarmLow != null && `LL ${t.alarmLow}`,
    t.warnLow != null && `L ${t.warnLow}`,
    t.warnHigh != null && `H ${t.warnHigh}`,
    t.alarmHigh != null && `HH ${t.alarmHigh}`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : '—';
}
