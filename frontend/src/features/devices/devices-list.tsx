'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { DeviceCredentials, DeviceDto } from '@industrix/contracts';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable } from '@/components/ui/data-table';
import { FilterBar } from '@/components/ui/filter-bar';
import { SearchInput } from '@/components/ui/search-input';
import { Select } from '@/components/ui/select';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { StatusBadge } from '@/components/ui/status-badge';
import { TablePagination } from '@/components/ui/table-pagination';
import { usePlantRooms } from '@/hooks/use-realtime';
import { useCan } from '@/hooks/use-session';
import { api } from '@/lib/api';
import { qk } from '@/lib/query-keys';
import { ACTIVE_FILTER, CONNECTIVITY_FILTER, DEVICE_TYPE_LABELS, PROTOCOL_LABELS, optionsOf } from '../shared/labels';
import { LastSeen } from '../shared/last-seen';
import { usePlantOptions } from '../shared/options';
import { useListState } from '../shared/use-list-state';
import { CredentialsDialog } from './credentials-dialog';
import { DeviceFormModal } from './device-form';

export function DevicesList() {
  const router = useRouter();
  const canManage = useCan('devices:manage');
  const [creating, setCreating] = useState(false);
  const [issued, setIssued] = useState<{ device: DeviceDto; credentials: DeviceCredentials } | null>(null);
  const { params, setFilter, setPage, setSort, sort } = useListState({ sortBy: 'code' });
  const plants = usePlantOptions();
  const q = useQuery({ queryKey: qk.devices.list(params), queryFn: ({ signal }) => api.list<DeviceDto>('/devices', params, signal), placeholderData: keepPreviousData });
  usePlantRooms([...new Set((q.data?.data ?? []).map((d) => d.plant.id))]);

  return (
    <PageContainer>
      <PageHeader
        title="Devices"
        description="PLCs, energy meters and sensors. Each device is its own MQTT client; connectivity follows the telemetry it delivers."
        actions={canManage && <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)}>Add device</Button>}
      />
      <Card bodyClassName="p-0">
        <FilterBar>
          <SearchInput value={params.search ?? ''} onChange={(v) => setFilter('search', v)} placeholder="Search code, name, serial" />
          <Select aria-label="Plant" placeholder="All plants" options={plants.options} value={(params.plantId as string) ?? ''} onChange={(e) => setFilter('plantId', e.target.value)} />
          <Select aria-label="Protocol" placeholder="All protocols" options={optionsOf(PROTOCOL_LABELS)} value={(params.protocol as string) ?? ''} onChange={(e) => setFilter('protocol', e.target.value)} />
          <Select aria-label="Type" placeholder="All types" options={optionsOf(DEVICE_TYPE_LABELS)} value={(params.type as string) ?? ''} onChange={(e) => setFilter('type', e.target.value)} />
          <Select aria-label="Connectivity" placeholder="Any connectivity" options={CONNECTIVITY_FILTER} value={(params.status as string) ?? ''} onChange={(e) => setFilter('status', e.target.value)} />
          <Select aria-label="State" placeholder="All states" options={ACTIVE_FILTER} value={(params.isActive as string) ?? ''} onChange={(e) => setFilter('isActive', e.target.value)} />
        </FilterBar>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <DataTable
            caption="Devices"
            rows={q.data?.data}
            loading={q.isLoading}
            rowKey={(d) => d.id}
            sort={sort}
            onSortChange={setSort}
            onRowClick={(d) => router.push(`/devices/${d.id}`)}
            empty={
              <EmptyState
                title="No devices found"
                description={canManage ? 'Add a device to a plant to issue its MQTT credentials, then define its tags.' : 'No devices match these filters.'}
                action={canManage && <Button variant="primary" onClick={() => setCreating(true)}>Add device</Button>}
              />
            }
            columns={[
              { key: 'code', header: 'Code', sortKey: 'code', cell: (d) => <span className="font-mono text-sm">{d.code}</span> },
              { key: 'name', header: 'Name', sortKey: 'name', cell: (d) => <span className="font-medium">{d.name}</span> },
              { key: 'type', header: 'Type', cell: (d) => DEVICE_TYPE_LABELS[d.type] },
              { key: 'protocol', header: 'Protocol', cell: (d) => PROTOCOL_LABELS[d.protocol] },
              { key: 'plant', header: 'Plant', cell: (d) => d.plant.name },
              { key: 'status', header: 'Connectivity', cell: (d) => <StatusBadge kind="connectivity" value={d.status} /> },
              { key: 'seen', header: 'Last seen', sortKey: 'lastSeenAt', cell: (d) => <LastSeen at={d.lastSeenAt} /> },
              { key: 'tags', header: 'Tags', align: 'right', cell: (d) => d.tagCount },
              { key: 'active', header: 'State', cell: (d) => <StatusBadge kind="active" value={d.isActive} /> },
            ]}
          />
        )}
        <TablePagination meta={q.data?.meta} onPageChange={setPage} />
      </Card>
      {canManage && (
        <DeviceFormModal
          open={creating}
          onOpenChange={setCreating}
          defaultPlantId={params.plantId as string | undefined}
          onCreated={(r) => setIssued({ device: r.device, credentials: r.credentials })}
        />
      )}
      <CredentialsDialog credentials={issued?.credentials ?? null} device={issued?.device ?? null} onClose={() => setIssued(null)} />
    </PageContainer>
  );
}
