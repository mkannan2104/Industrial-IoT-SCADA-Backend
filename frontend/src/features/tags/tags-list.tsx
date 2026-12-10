'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { TagDto } from '@industrix/contracts';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FilterBar } from '@/components/ui/filter-bar';
import { SearchInput } from '@/components/ui/search-input';
import { Select } from '@/components/ui/select';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { TablePagination } from '@/components/ui/table-pagination';
import { useCan } from '@/hooks/use-session';
import { api } from '@/lib/api';
import { qk } from '@/lib/query-keys';
import { ACTIVE_FILTER, DATA_TYPE_LABELS, optionsOf } from '../shared/labels';
import { useDeviceOptions, useGatewayOptions, usePlantOptions } from '../shared/options';
import { useListState } from '../shared/use-list-state';
import { TagFormModal } from './tag-form';
import { TagsTable } from './tags-table';

export function TagsList() {
  const canManage = useCan('tags:manage');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<TagDto | null>(null);
  const { params, setFilter, setPage, setSort, sort } = useListState({ sortBy: 'key', pageSize: 50 });
  const plants = usePlantOptions();
  const gateways = useGatewayOptions(params.plantId as string | undefined);
  const devices = useDeviceOptions({ plantId: params.plantId as string | undefined, gatewayId: params.gatewayId as string | undefined });
  const q = useQuery({ queryKey: qk.tags.list(params), queryFn: ({ signal }) => api.list<TagDto>('/tags', params, signal), placeholderData: keepPreviousData });

  return (
    <PageContainer>
      <PageHeader
        title="Tags"
        description="Measured points of each device: data type, unit, polling interval, engineering range and alarm thresholds."
        actions={canManage && <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)}>Create tag</Button>}
      />
      <Card bodyClassName="p-0">
        <FilterBar>
          <SearchInput value={params.search ?? ''} onChange={(v) => setFilter('search', v)} placeholder="Search key or name" />
          <Select aria-label="Plant" placeholder="All plants" options={plants.options} value={(params.plantId as string) ?? ''} onChange={(e) => { setFilter('gatewayId', undefined); setFilter('deviceId', undefined); setFilter('plantId', e.target.value); }} />
          <Select aria-label="Gateway" placeholder="All gateways" options={gateways.options} value={(params.gatewayId as string) ?? ''} onChange={(e) => { setFilter('deviceId', undefined); setFilter('gatewayId', e.target.value); }} />
          <Select aria-label="Device" placeholder="All devices" options={devices.options} value={(params.deviceId as string) ?? ''} onChange={(e) => setFilter('deviceId', e.target.value)} />
          <Select aria-label="Data type" placeholder="All types" options={optionsOf(DATA_TYPE_LABELS)} value={(params.dataType as string) ?? ''} onChange={(e) => setFilter('dataType', e.target.value)} />
          <Select aria-label="State" placeholder="All states" options={ACTIVE_FILTER} value={(params.isActive as string) ?? ''} onChange={(e) => setFilter('isActive', e.target.value)} />
        </FilterBar>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <TagsTable
            rows={q.data?.data}
            loading={q.isLoading}
            sort={sort}
            onSortChange={setSort}
            onEdit={setEditing}
            canManage={canManage}
            empty={
              <EmptyState
                title="No tags found"
                description={canManage ? 'Create tags for each value a device publishes. Unknown keys are rejected at ingestion.' : 'No tags match these filters.'}
                action={canManage && <Button variant="primary" onClick={() => setCreating(true)}>Create tag</Button>}
              />
            }
          />
        )}
        <TablePagination meta={q.data?.meta} onPageChange={setPage} />
      </Card>
      {canManage && (
        <>
          <TagFormModal open={creating} onOpenChange={setCreating} defaultDeviceId={params.deviceId as string | undefined} />
          <TagFormModal open={!!editing} onOpenChange={(o) => !o && setEditing(null)} tag={editing ?? undefined} />
        </>
      )}
    </PageContainer>
  );
}
