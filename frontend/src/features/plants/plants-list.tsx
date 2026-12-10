'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { PlantDto } from '@industrix/contracts';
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
import { useCan } from '@/hooks/use-session';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { useListState } from '../shared/use-list-state';
import { PlantFormModal } from './plant-form';

export const ACTIVE_FILTER = [
  { value: 'true', label: 'Active' },
  { value: 'false', label: 'Inactive' },
];

export function PlantsList() {
  const router = useRouter();
  const canManage = useCan('plants:manage');
  const [creating, setCreating] = useState(false);
  const { params, setFilter, setPage, setSort, sort } = useListState({ sortBy: 'name' });
  const q = useQuery({ queryKey: qk.plants.list(params), queryFn: ({ signal }) => api.list<PlantDto>('/plants', params, signal), placeholderData: keepPreviousData });

  return (
    <PageContainer>
      <PageHeader
        title="Plants"
        description="Sites that own gateways, devices and their data. Operators only see plants they are assigned to."
        actions={canManage && <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)}>Create plant</Button>}
      />
      <Card bodyClassName="p-0">
        <FilterBar>
          <SearchInput value={params.search ?? ''} onChange={(v) => setFilter('search', v)} placeholder="Search name, code, location" />
          <Select aria-label="Status" placeholder="All statuses" options={ACTIVE_FILTER} value={(params.isActive as string) ?? ''} onChange={(e) => setFilter('isActive', e.target.value)} />
        </FilterBar>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <DataTable
            caption="Plants"
            rows={q.data?.data}
            loading={q.isLoading}
            rowKey={(p) => p.id}
            sort={sort}
            onSortChange={setSort}
            onRowClick={(p) => router.push(`/plants/${p.id}`)}
            empty={
              <EmptyState
                title="No plants found"
                description={canManage ? 'Create the first plant to start onboarding gateways.' : 'No plants match, or you are not assigned to any plant.'}
                action={canManage && <Button variant="primary" onClick={() => setCreating(true)}>Create plant</Button>}
              />
            }
            columns={[
              { key: 'name', header: 'Name', sortKey: 'name', cell: (p) => <span className="font-medium">{p.name}</span> },
              { key: 'code', header: 'Code', sortKey: 'code', cell: (p) => <span className="font-mono text-sm">{p.code}</span> },
              { key: 'location', header: 'Location', cell: (p) => p.location ?? <span className="text-text-subtle">—</span> },
              { key: 'gw', header: 'Gateways', align: 'right', cell: (p) => p.counts.gateways },
              { key: 'dev', header: 'Devices', align: 'right', cell: (p) => p.counts.devices },
              { key: 'status', header: 'Status', cell: (p) => <StatusBadge kind="active" value={p.isActive} /> },
              { key: 'created', header: 'Created', sortKey: 'createdAt', cell: (p) => <span className="tabular text-text-muted">{formatDateTime(p.createdAt)}</span> },
            ]}
          />
        )}
        <TablePagination meta={q.data?.meta} onPageChange={setPage} />
      </Card>
      {canManage && <PlantFormModal open={creating} onOpenChange={setCreating} />}
    </PageContainer>
  );
}
