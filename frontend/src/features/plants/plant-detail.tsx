'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { Pencil } from 'lucide-react';
import type { PlantDto } from '@industrix/contracts';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button, buttonClasses } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DescriptionList } from '@/components/ui/description-list';
import { ErrorState, LoadingState, NotFound } from '@/components/ui/states';
import { StatusBadge } from '@/components/ui/status-badge';
import { Tabs } from '@/components/ui/tabs';
import { useCan } from '@/hooks/use-session';
import { usePlantRooms } from '@/hooks/use-realtime';
import { api } from '@/lib/api';
import { ApiError } from '@/lib/api-error';
import { formatDateTime } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { ActivationButton } from '../shared/activation-button';
import { ConnectivityEvents } from '../shared/connectivity-events';
import { DevicesTable, GatewaysTable } from '../shared/resource-tables';
import { PlantFormModal } from './plant-form';
import { PlantUsers } from './plant-users';

export function PlantDetail({ id }: { id: string }) {
  const canManage = useCan('plants:manage');
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: qk.plants.detail(id), queryFn: ({ signal }) => api.get<PlantDto>(`/plants/${id}`, undefined, signal) });
  usePlantRooms(q.data ? [q.data.id] : []);

  if (q.isError) {
    if (q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 403)) {
      return <PageContainer><NotFound title="Plant not found" description="It may not exist or you may not have access to it." action={<Link href="/plants" className={buttonClasses()}>Back to plants</Link>} /></PageContainer>;
    }
    return <PageContainer><ErrorState error={q.error} onRetry={() => void q.refetch()} /></PageContainer>;
  }
  if (!q.data) return <PageContainer><LoadingState label="Loading plant" /></PageContainer>;
  const p = q.data;

  return (
    <PageContainer>
      <PageHeader
        title={p.name}
        breadcrumbs={[{ label: 'Plants', href: '/plants' }, { label: p.code }]}
        meta={<StatusBadge kind="active" value={p.isActive} />}
        actions={canManage && (
          <>
            <Button icon={<Pencil className="size-3.5" />} onClick={() => setEditing(true)}>Edit</Button>
            <ActivationButton resource="plants" id={p.id} isActive={p.isActive} name={p.name} invalidate={[qk.plants.root, ['dashboard']]} />
          </>
        )}
      />
      <div className="flex flex-col gap-5">
        <Card title="Details">
          <DescriptionList
            items={[
              { label: 'Code', value: <span className="font-mono">{p.code}</span> },
              { label: 'Location', value: p.location ?? '—' },
              { label: 'Time zone', value: p.timezone },
              { label: 'Gateways', value: p.counts.gateways },
              { label: 'Devices', value: p.counts.devices },
              { label: 'Assigned users', value: p.counts.users },
              { label: 'Created', value: formatDateTime(p.createdAt) },
              { label: 'Updated', value: formatDateTime(p.updatedAt) },
              { label: 'Description', value: p.description ?? '—' },
            ]}
          />
        </Card>
        <Card bodyClassName="p-0">
          <Tabs
            tabs={[
              { value: 'gateways', label: 'Gateways', content: <GatewaysTable filter={{ plantId: p.id }} emptyText="Register a gateway for this plant on the Gateways page." /> },
              { value: 'devices', label: 'Devices', content: <DevicesTable filter={{ plantId: p.id }} emptyText="Devices are added to a gateway of this plant." /> },
              { value: 'users', label: 'Operator access', content: <PlantUsers plantId={p.id} plantName={p.name} canManage={canManage} /> },
              { value: 'events', label: 'Connectivity', content: <ConnectivityEvents filter={{ plantId: p.id }} /> },
            ]}
          />
        </Card>
      </div>
      {canManage && <PlantFormModal open={editing} onOpenChange={setEditing} plant={p} />}
    </PageContainer>
  );
}
