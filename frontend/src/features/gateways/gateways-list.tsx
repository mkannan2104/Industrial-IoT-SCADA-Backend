'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { GatewayCredentials, GatewayDto } from '@industrix/contracts';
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
import { ACTIVE_FILTER, CONNECTIVITY_FILTER } from '../shared/labels';
import { LastSeen } from '../shared/last-seen';
import { usePlantOptions } from '../shared/options';
import { useListState } from '../shared/use-list-state';
import { CredentialsDialog } from './credentials-dialog';
import { GatewayFormModal } from './gateway-form';

export function GatewaysList() {
  const router = useRouter();
  const canManage = useCan('gateways:manage');
  const [creating, setCreating] = useState(false);
  const [issued, setIssued] = useState<{ name: string; credentials: GatewayCredentials } | null>(null);
  const plants = usePlantOptions();
  const { params, setFilter, setPage, setSort, sort } = useListState({ sortBy: 'code' });
  const q = useQuery({ queryKey: qk.gateways.list(params), queryFn: ({ signal }) => api.list<GatewayDto>('/gateways', params, signal), placeholderData: keepPreviousData });
  // Connectivity changes arrive per plant room; the bridge invalidates gateway queries on each change.
  usePlantRooms([...new Set((q.data?.data ?? []).map((g) => g.plant.id))]);

  return (
    <PageContainer>
      <PageHeader
        title="Gateways"
        description="Edge gateways publish telemetry over MQTT with their own credentials. Status updates live."
        actions={canManage && <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)}>Register gateway</Button>}
      />
      <Card bodyClassName="p-0">
        <FilterBar>
          <SearchInput value={params.search ?? ''} onChange={(v) => setFilter('search', v)} placeholder="Search code or name" />
          <Select aria-label="Plant" placeholder="All plants" options={plants.options} value={(params.plantId as string) ?? ''} onChange={(e) => setFilter('plantId', e.target.value)} />
          <Select aria-label="Connectivity" placeholder="Any connectivity" options={CONNECTIVITY_FILTER} value={(params.status as string) ?? ''} onChange={(e) => setFilter('status', e.target.value)} />
          <Select aria-label="State" placeholder="All states" options={ACTIVE_FILTER} value={(params.isActive as string) ?? ''} onChange={(e) => setFilter('isActive', e.target.value)} />
        </FilterBar>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <DataTable
            caption="Gateways"
            rows={q.data?.data}
            loading={q.isLoading}
            rowKey={(g) => g.id}
            sort={sort}
            onSortChange={setSort}
            onRowClick={(g) => router.push(`/gateways/${g.id}`)}
            empty={
              <EmptyState
                title="No gateways found"
                description={canManage ? 'Register a gateway to issue its MQTT credentials.' : 'No gateways match these filters.'}
                action={canManage && <Button variant="primary" onClick={() => setCreating(true)}>Register gateway</Button>}
              />
            }
            columns={[
              { key: 'code', header: 'Code', sortKey: 'code', cell: (g) => <span className="font-mono text-sm">{g.code}</span> },
              { key: 'name', header: 'Name', sortKey: 'name', cell: (g) => <span className="font-medium">{g.name}</span> },
              { key: 'plant', header: 'Plant', cell: (g) => g.plant.name },
              { key: 'status', header: 'Connectivity', cell: (g) => <StatusBadge kind="connectivity" value={g.status} /> },
              { key: 'seen', header: 'Last seen', sortKey: 'lastSeenAt', cell: (g) => <LastSeen at={g.lastSeenAt} /> },
              { key: 'devices', header: 'Devices', align: 'right', cell: (g) => g.deviceCount },
              { key: 'active', header: 'State', cell: (g) => <StatusBadge kind="active" value={g.isActive} /> },
            ]}
          />
        )}
        <TablePagination meta={q.data?.meta} onPageChange={setPage} />
      </Card>
      {canManage && (
        <GatewayFormModal
          open={creating}
          onOpenChange={setCreating}
          defaultPlantId={params.plantId as string | undefined}
          onCreated={(r) => setIssued({ name: r.gateway.name, credentials: r.credentials })}
        />
      )}
      <CredentialsDialog credentials={issued?.credentials ?? null} gatewayName={issued?.name ?? ''} onClose={() => setIssued(null)} />
    </PageContainer>
  );
}
