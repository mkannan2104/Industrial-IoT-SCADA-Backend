'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { KeyRound, Pencil } from 'lucide-react';
import type { GatewayCredentials, GatewayDto, GatewayWithCredentials } from '@industrix/contracts';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button, buttonClasses } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DescriptionList } from '@/components/ui/description-list';
import { EmptyState, ErrorState, LoadingState, NotFound } from '@/components/ui/states';
import { StatusBadge } from '@/components/ui/status-badge';
import { Tabs } from '@/components/ui/tabs';
import { usePlantRooms } from '@/hooks/use-realtime';
import { useCan } from '@/hooks/use-session';
import { api } from '@/lib/api';
import { ApiError } from '@/lib/api-error';
import { formatDateTime, formatDuration } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { ActivationButton } from '../shared/activation-button';
import { ConnectivityEvents } from '../shared/connectivity-events';
import { LastSeen } from '../shared/last-seen';
import { DevicesTable } from '../shared/resource-tables';
import { useMutationToast } from '../shared/use-mutation-toast';
import { CredentialsDialog } from './credentials-dialog';
import { GatewayConfigCard } from './gateway-config-card';
import { GatewayFormModal } from './gateway-form';

export function GatewayDetail({ id }: { id: string }) {
  const canManage = useCan('gateways:manage');
  const [editing, setEditing] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [issued, setIssued] = useState<GatewayCredentials | null>(null);
  const q = useQuery({ queryKey: qk.gateways.detail(id), queryFn: ({ signal }) => api.get<GatewayDto>(`/gateways/${id}`, undefined, signal) });
  usePlantRooms(q.data ? [q.data.plant.id] : []);
  const rotate = useMutationToast({
    mutationFn: () => api.post<GatewayWithCredentials>(`/gateways/${id}/rotate-credentials`),
    invalidate: [qk.gateways.root],
    success: 'Credentials rotated. The previous password no longer works.',
    errorTitle: 'Could not rotate credentials',
  });

  if (q.isError) {
    if (q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 403)) {
      return <PageContainer><NotFound title="Gateway not found" description="It may not exist or you may not have access to its plant." action={<Link href="/gateways" className={buttonClasses()}>Back to gateways</Link>} /></PageContainer>;
    }
    return <PageContainer><ErrorState error={q.error} onRetry={() => void q.refetch()} /></PageContainer>;
  }
  if (!q.data) return <PageContainer><LoadingState label="Loading gateway" /></PageContainer>;
  const g = q.data;
  const metadata = Object.entries(g.metadata).sort(([a], [b]) => a.localeCompare(b));

  return (
    <PageContainer>
      <PageHeader
        title={g.name}
        breadcrumbs={[{ label: 'Gateways', href: '/gateways' }, { label: g.code }]}
        meta={<><StatusBadge kind="connectivity" value={g.status} /><StatusBadge kind="active" value={g.isActive} /></>}
        actions={canManage && (
          <>
            <Button icon={<Pencil className="size-3.5" />} onClick={() => setEditing(true)}>Edit</Button>
            <Button icon={<KeyRound className="size-3.5" />} onClick={() => setConfirmRotate(true)}>Rotate credentials</Button>
            <ActivationButton resource="gateways" id={g.id} isActive={g.isActive} name={g.name} invalidate={[qk.gateways.root, qk.devices.root, ['dashboard']]} />
          </>
        )}
      />
      <div className="flex flex-col gap-5">
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <Card title="Status" className="lg:col-span-1">
            <DescriptionList
              columns={1}
              items={[
                { label: 'Connectivity', value: <StatusBadge kind="connectivity" value={g.status} /> },
                { label: 'Last seen', value: <LastSeen at={g.lastSeenAt} /> },
                { label: 'Status since', value: formatDateTime(g.statusChangedAt) },
                { label: 'Offline after', value: `${formatDuration(g.effectiveOfflineTimeoutSeconds)}${g.offlineTimeoutSeconds == null ? ' (platform default)' : ''}` },
                { label: 'Credentials issued', value: formatDateTime(g.credentialsIssuedAt) },
              ]}
            />
          </Card>
          <Card title="Details" className="lg:col-span-2">
            <DescriptionList
              items={[
                { label: 'Code', value: <span className="font-mono">{g.code}</span> },
                { label: 'Plant', value: <Link className="text-accent hover:underline" href={`/plants/${g.plant.id}`}>{g.plant.name}</Link> },
                { label: 'Devices', value: g.deviceCount },
                { label: 'Created', value: formatDateTime(g.createdAt) },
                { label: 'Description', value: g.description ?? '—' },
              ]}
            />
          </Card>
        </div>
        <GatewayConfigCard gatewayId={g.id} />
        <Card bodyClassName="p-0">
          <Tabs
            tabs={[
              { value: 'devices', label: 'Devices', content: <DevicesTable filter={{ gatewayId: g.id }} emptyText="Add devices to this gateway on the Devices page." /> },
              { value: 'events', label: 'Connectivity', content: <ConnectivityEvents filter={{ gatewayId: g.id }} /> },
              {
                value: 'metadata',
                label: 'Metadata',
                content: metadata.length === 0 ? (
                  <EmptyState title="No metadata" description="Labels set here and values the gateway reports (reported.*) appear in this list." />
                ) : (
                  <div className="p-4">
                    <DescriptionList items={metadata.map(([k, v]) => ({ label: k, value: <span className="font-mono text-sm break-all">{v}</span> }))} />
                  </div>
                ),
              },
            ]}
          />
        </Card>
      </div>
      {canManage && (
        <>
          <GatewayFormModal open={editing} onOpenChange={setEditing} gateway={g} />
          <ConfirmDialog
            open={confirmRotate}
            onOpenChange={setConfirmRotate}
            title={`Rotate credentials for ${g.name}?`}
            description="A new password is generated and the current one stops working immediately. The gateway stays disconnected until it is configured with the new password."
            confirmLabel="Rotate credentials"
            tone="danger"
            onConfirm={async () => {
              const r = await rotate.mutateAsync(undefined);
              setIssued(r.credentials);
            }}
          />
        </>
      )}
      <CredentialsDialog credentials={issued} gatewayName={g.name} onClose={() => setIssued(null)} />
    </PageContainer>
  );
}
