'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Activity, Cpu, Factory, Router, Tags } from 'lucide-react';
import type { DashboardSummaryDto } from '@industrix/contracts';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { buttonClasses } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable } from '@/components/ui/data-table';
import { MetricCard } from '@/components/ui/metric-card';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/states';
import { StatusBadge } from '@/components/ui/status-badge';
import { useNow } from '@/hooks/use-now';
import { usePlantRooms } from '@/hooks/use-realtime';
import { useCan } from '@/hooks/use-session';
import { api } from '@/lib/api';
import { formatDateTime, formatInteger, formatRelative } from '@/lib/format';
import { qk } from '@/lib/query-keys';

function counts(c: DashboardSummaryDto['gateways']) {
  return [
    { label: 'online', value: c.online, tone: 'online' as const },
    { label: 'offline', value: c.offline, tone: 'offline' as const },
    { label: 'never seen', value: c.unknown, tone: 'unknown' as const },
  ];
}

export function Overview() {
  const now = useNow(5_000);
  const canManage = useCan('plants:manage');
  const q = useQuery({ queryKey: qk.dashboard(), queryFn: ({ signal }) => api.get<DashboardSummaryDto>('/dashboard/summary', undefined, signal) });
  usePlantRooms(q.data?.perPlant.map((p) => p.plantId) ?? []);
  const d = q.data;

  return (
    <PageContainer>
      <PageHeader title="Overview" description="Fleet connectivity and data flow across the plants you can access. Values update live." />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !d ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      ) : d.plants.total === 0 ? (
        <Card>
          <EmptyState
            title="No plants yet"
            description={canManage ? 'Create a plant, register a gateway and its devices to start collecting telemetry.' : 'You are not assigned to any plant. Ask an administrator for access.'}
            action={canManage && <Link href="/plants" className={buttonClasses('primary')}>Go to plants</Link>}
          />
        </Card>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <MetricCard label="Plants" icon={<Factory className="size-4" />} value={d.plants.active} hint={`${d.plants.total} total, ${d.plants.total - d.plants.active} inactive`} />
            <MetricCard label="Gateways" icon={<Router className="size-4" />} value={d.gateways.total} breakdown={counts(d.gateways)} />
            <MetricCard label="Devices" icon={<Cpu className="size-4" />} value={d.devices.total} breakdown={counts(d.devices)} />
            <MetricCard label="Active tags" icon={<Tags className="size-4" />} value={formatInteger(d.activeTags)} />
            <MetricCard
              label="Readings, last hour"
              icon={<Activity className="size-4" />}
              value={formatInteger(d.readingsLastHour)}
              hint={d.lastReadingAt ? `Last reading ${formatRelative(d.lastReadingAt, now)}` : 'No readings stored yet'}
            />
          </div>
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
            <Card title="Plants" description="Active gateways and devices per plant" className="xl:col-span-3" bodyClassName="p-0">
              <DataTable
                caption="Plants"
                rows={d.perPlant}
                rowKey={(p) => p.plantId}
                empty={<EmptyState title="No active plants" />}
                columns={[
                  { key: 'name', header: 'Plant', cell: (p) => <Link className="font-medium hover:underline" href={`/plants/${p.plantId}`}>{p.name}</Link> },
                  { key: 'code', header: 'Code', cell: (p) => <span className="font-mono text-sm text-text-muted">{p.code}</span> },
                  { key: 'gw', header: 'Gateways online', align: 'right', cell: (p) => `${p.gateways.online} / ${p.gateways.total}` },
                  { key: 'dev', header: 'Devices online', align: 'right', cell: (p) => `${p.devices.online} / ${p.devices.total}` },
                  { key: 'tags', header: 'Tags', align: 'right', cell: (p) => p.activeTags },
                ]}
              />
            </Card>
            <Card title="Recent connectivity changes" className="xl:col-span-2" bodyClassName="p-0">
              {d.recentConnectivityEvents.length === 0 ? (
                <EmptyState title="No changes recorded" description="Online and offline transitions appear here." />
              ) : (
                <ul className="divide-y divide-border">
                  {d.recentConnectivityEvents.map((e) => (
                    <li key={e.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <div className="min-w-0">
                        <Link href={e.entityType === 'GATEWAY' ? `/gateways/${e.entityId}` : `/devices/${e.entityId}`} className="block truncate font-medium hover:underline">
                          {e.name || e.code}
                        </Link>
                        <span className="text-sm text-text-subtle">
                          {e.entityType === 'GATEWAY' ? 'Gateway' : 'Device'} · {e.reason} · <span className="tabular">{formatDateTime(e.occurredAt)}</span>
                        </span>
                      </div>
                      <StatusBadge kind="connectivity" value={e.toStatus} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      )}
    </PageContainer>
  );
}
