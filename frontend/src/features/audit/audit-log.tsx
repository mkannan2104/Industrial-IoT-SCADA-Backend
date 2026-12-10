'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES, type AuditLogDto, type Paginated } from '@industrix/contracts';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable } from '@/components/ui/data-table';
import { FilterBar } from '@/components/ui/filter-bar';
import { FormError } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { AccessDenied, EmptyState, ErrorState } from '@/components/ui/states';
import { Badge } from '@/components/ui/status-badge';
import { TablePagination } from '@/components/ui/table-pagination';
import { useCan } from '@/hooks/use-session';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { usePlantOptions } from '../shared/options';

export function actionLabel(a: string): string {
  return a.toLowerCase().split('_').map((w, i) => (i === 0 ? w[0]!.toUpperCase() + w.slice(1) : w)).join(' ');
}

const ACTION_OPTIONS = AUDIT_ACTIONS.map((a) => ({ value: a, label: actionLabel(a) }));
const ENTITY_OPTIONS = AUDIT_ENTITY_TYPES.map((e) => ({ value: e, label: e[0] + e.slice(1).toLowerCase() }));

function tone(a: string) {
  if (a.endsWith('FAILED') || a.includes('REUSE')) return 'alarm' as const;
  if (a.endsWith('DEACTIVATED') || a.endsWith('ROTATED') || a.endsWith('RESET')) return 'warn' as const;
  return 'unknown' as const;
}

interface Filters {
  action?: string;
  entityType?: string;
  plantId?: string;
  from?: string;
  to?: string;
}

export function AuditLog() {
  const canView = useCan('audit:view');
  const [filters, setFilters] = useState<Filters>({});
  const [page, setPage] = useState(1);
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');
  const [rangeError, setRangeError] = useState<string | null>(null);
  const plants = usePlantOptions();
  const params = { ...filters, page, pageSize: 50 };
  const q = useQuery({
    queryKey: qk.audit(params),
    queryFn: ({ signal }) => api.request<Paginated<AuditLogDto>>('/audit-logs', { query: params, signal }),
    placeholderData: keepPreviousData,
    enabled: canView,
  });

  if (!canView) return <PageContainer><AccessDenied description="Only administrators can view the audit log." /></PageContainer>;

  const set = (k: keyof Filters, v: string) => {
    setFilters((f) => ({ ...f, [k]: v || undefined }));
    setPage(1);
  };
  const applyRange = () => {
    setRangeError(null);
    const from = fromInput ? new Date(fromInput) : undefined;
    const to = toInput ? new Date(toInput) : undefined;
    if (from && to && from >= to) return setRangeError('The end must be after the start');
    setFilters((f) => ({ ...f, from: from?.toISOString(), to: to?.toISOString() }));
    setPage(1);
  };

  return (
    <PageContainer>
      <PageHeader title="Audit log" description="Security and configuration changes, newest first. Details never contain secrets." />
      <Card bodyClassName="p-0">
        <FilterBar>
          <Select aria-label="Action" placeholder="All actions" options={ACTION_OPTIONS} value={filters.action ?? ''} onChange={(e) => set('action', e.target.value)} />
          <Select aria-label="Entity" placeholder="All entities" options={ENTITY_OPTIONS} value={filters.entityType ?? ''} onChange={(e) => set('entityType', e.target.value)} />
          <Select aria-label="Plant" placeholder="All plants" options={plants.options} value={filters.plantId ?? ''} onChange={(e) => set('plantId', e.target.value)} />
          <Input type="datetime-local" aria-label="From" value={fromInput} onChange={(e) => setFromInput(e.target.value)} className="w-52" />
          <Input type="datetime-local" aria-label="To" value={toInput} onChange={(e) => setToInput(e.target.value)} className="w-52" />
          <Button onClick={applyRange}>Apply range</Button>
        </FilterBar>
        {rangeError && <div className="px-4 pb-2"><FormError message={rangeError} /></div>}
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <DataTable
            caption="Audit log"
            rows={q.data?.data}
            loading={q.isLoading}
            rowKey={(r) => r.id}
            empty={<EmptyState title="No audit entries" description="No entries match these filters." />}
            columns={[
              { key: 'time', header: 'Time', cell: (r) => <span className="tabular whitespace-nowrap">{formatDateTime(r.occurredAt)}</span> },
              { key: 'action', header: 'Action', cell: (r) => <Badge tone={tone(r.action)} dot={false}>{actionLabel(r.action)}</Badge> },
              { key: 'actor', header: 'Actor', cell: (r) => r.actor ? <span title={r.actor.email}>{r.actor.fullName}</span> : <span className="text-text-muted">{r.actorLabel ?? 'system'}</span> },
              { key: 'entity', header: 'Entity', cell: (r) => <span className="text-sm">{r.entityType}{r.entityId && <span className="ml-1 font-mono text-text-subtle">{r.entityId.slice(0, 8)}</span>}</span> },
              { key: 'ip', header: 'IP', cell: (r) => <span className="font-mono text-sm text-text-muted">{r.ipAddress ?? '—'}</span> },
              {
                key: 'details',
                header: 'Details',
                cell: (r) =>
                  Object.keys(r.details).length === 0 && !r.userAgent ? (
                    <span className="text-text-subtle">—</span>
                  ) : (
                    <details className="group max-w-md">
                      <summary className="cursor-pointer text-sm text-accent hover:underline">Show</summary>
                      <pre className="mt-1.5 max-h-64 overflow-auto rounded-md bg-surface-sunken p-2 font-mono text-xs whitespace-pre-wrap break-all">
                        {JSON.stringify({ ...r.details, ...(r.entityId ? { entityId: r.entityId } : {}), ...(r.userAgent ? { userAgent: r.userAgent } : {}) }, null, 2)}
                      </pre>
                    </details>
                  ),
              },
            ]}
          />
        )}
        <TablePagination meta={q.data?.meta} onPageChange={setPage} />
      </Card>
    </PageContainer>
  );
}
