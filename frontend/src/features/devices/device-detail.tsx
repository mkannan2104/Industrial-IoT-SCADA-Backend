'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { ChartLine, KeyRound, Pencil, PlugZap, Plus } from 'lucide-react';
import { describeProtocolConfig, type ConnectionTestDto, type DeviceDto, type DeviceSaveResult, type DeviceWithCredentials, type LatestReadingDto, type TagDto } from '@industrix/contracts';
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
import { ConnectionTestDialog } from '../diagnostics/connection-test-dialog';
import { ConnectionTestHistory } from '../diagnostics/connection-test-history';
import { TestTargetPicker, useTestTarget } from '../diagnostics/test-target';
import { useConnectionTestRunner } from '../diagnostics/use-connection-test';
import { ActivationButton } from '../shared/activation-button';
import { ConnectivityEvents } from '../shared/connectivity-events';
import { useMutationToast } from '../shared/use-mutation-toast';
import { DEVICE_TYPE_LABELS, PROTOCOL_LABELS } from '../shared/labels';
import { LastSeen } from '../shared/last-seen';
import { TagFormModal } from '../tags/tag-form';
import { TagsTable } from '../tags/tags-table';
import { LatestValuesGrid } from '../telemetry/latest-values';
import { CollectionControl } from './collection';
import { CollectorStatusBadge } from './collector-status';
import { CredentialsDialog } from './credentials-dialog';
import { DeviceConfigCard } from './device-config-card';
import { DeviceFormModal } from './device-form';
import { PROTOCOL_HELP, describeFields } from './protocol-fields';

function DeviceTags({ device, canManage }: { device: DeviceDto; canManage: boolean }) {
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<TagDto | null>(null);
  const params = { deviceId: device.id, pageSize: 500, sortBy: 'key' };
  const q = useQuery({ queryKey: qk.tags.list(params), queryFn: ({ signal }) => api.list<TagDto>('/tags', params, signal) });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <>
      {canManage && (
        <div className="flex justify-end border-b border-border px-4 py-2.5">
          <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)}>Add tag</Button>
        </div>
      )}
      <TagsTable
        rows={q.data?.data}
        loading={q.isLoading}
        showDevice={false}
        canManage={canManage}
        onEdit={setEditing}
        empty={<EmptyState title="No tags defined" description="Define a tag for every value this device publishes." />}
      />
      {canManage && (
        <>
          <TagFormModal open={creating} onOpenChange={setCreating} defaultDeviceId={device.id} />
          <TagFormModal open={!!editing} onOpenChange={(o) => !o && setEditing(null)} tag={editing ?? undefined} />
        </>
      )}
    </>
  );
}

function DeviceLatest({ deviceId }: { deviceId: string }) {
  const params = { deviceId };
  const q = useQuery({ queryKey: qk.latest(params), queryFn: ({ signal }) => api.get<LatestReadingDto[]>('/telemetry/latest', params, signal) });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <LoadingState label="Loading latest values" />;
  if (q.data.length === 0) return <EmptyState title="No active tags" description="Latest values appear once tags are defined and the device reports them." />;
  return <LatestValuesGrid readings={q.data} />;
}

/** Saved protocol settings (read-only), recent connection tests and the test launcher. */
export function DeviceConnection({ device, canTest }: { device: DeviceDto; canTest: boolean }) {
  const runner = useConnectionTestRunner();
  const [open, setOpen] = useState(false);
  const [targetLabel, setTargetLabel] = useState<string | undefined>(undefined);
  const fields = describeFields(device.protocol, device.protocolConfig);
  const testable = device.protocol !== 'MQTT';
  const byCollector = device.collection === 'PLATFORM';
  const target = useTestTarget(device.protocol, device.id, canTest && testable);
  const startTest = () => {
    const built = target.build();
    if (!built) return;
    runner.run(built.target ? { deviceId: device.id, target: built.target } : { deviceId: device.id });
    setTargetLabel(built.label);
    setOpen(true);
  };
  const openRun = (t: ConnectionTestDto) => {
    runner.show(t.id, { deviceId: device.id });
    setTargetLabel(t.target);
    setOpen(true);
  };
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
      <Card title="Protocol settings" description={`${PROTOCOL_LABELS[device.protocol]} · ${describeProtocolConfig(device.protocol, device.protocolConfig)}`}>
        {fields.length === 0 ? (
          <p className="text-base text-text-muted">{PROTOCOL_HELP[device.protocol]}</p>
        ) : (
          <DescriptionList columns={2} items={fields.map((f) => ({ label: f.label, value: <span className="font-mono text-sm">{f.value}</span> }))} />
        )}
      </Card>
      <Card
        title="Connection tests"
        description={
          byCollector
            ? 'Run by the platform collector with read-only requests to check that it can reach the equipment.'
            : "Run through the device's remote agent with read-only requests to check that it can reach the equipment."
        }
        className="lg:col-span-2"
        bodyClassName="p-0"
      >
        {canTest && testable && (
          <div className="flex flex-col gap-2 border-b border-border px-4 py-3 sm:flex-row sm:items-start sm:justify-between">
            <TestTargetPicker state={target} idPrefix="device-test" />
            <Button size="sm" className="shrink-0 self-start" icon={<PlugZap className="size-3.5" />} onClick={startTest}>Test connection</Button>
          </div>
        )}
        <ConnectionTestHistory deviceId={device.id} onOpen={openRun} />
      </Card>
      <ConnectionTestDialog
        open={open}
        onOpenChange={setOpen}
        runner={runner}
        context={{ protocol: device.protocol, config: device.protocolConfig, device: device.code, executedBy: byCollector ? 'COLLECTOR' : 'AGENT', target: targetLabel }}
      />
    </div>
  );
}

export function DeviceDetail({ id }: { id: string }) {
  const canManage = useCan('devices:manage');
  const [editing, setEditing] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  /** One-time credentials (rotation or switch to Remote agent) with the device they belong to. */
  const [issued, setIssued] = useState<DeviceSaveResult | null>(null);
  const q = useQuery({ queryKey: qk.devices.detail(id), queryFn: ({ signal }) => api.get<DeviceDto>(`/devices/${id}`, undefined, signal) });
  usePlantRooms(q.data ? [q.data.plant.id] : []);
  const rotate = useMutationToast({
    mutationFn: () => api.post<DeviceWithCredentials>(`/devices/${id}/rotate-credentials`),
    invalidate: [qk.devices.root],
    success: 'Credentials rotated. The previous password no longer works.',
    errorTitle: 'Could not rotate credentials',
    // The result carries the new password: drop it from the mutation cache once it is handed to the dialog.
    secretResult: true,
  });

  if (q.isError) {
    if (q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 403)) {
      return <PageContainer><NotFound title="Device not found" description="It may not exist or you may not have access to its plant." action={<Link href="/devices" className={buttonClasses()}>Back to devices</Link>} /></PageContainer>;
    }
    return <PageContainer><ErrorState error={q.error} onRetry={() => void q.refetch()} /></PageContainer>;
  }
  if (!q.data) return <PageContainer><LoadingState label="Loading device" /></PageContainer>;
  const d = q.data;
  const metadata = Object.entries(d.metadata).sort(([a], [b]) => a.localeCompare(b));
  const remote = d.collection === 'REMOTE_AGENT';
  const onCollectionChanged = (r: DeviceSaveResult) => {
    if (r.credentials) setIssued(r);
  };

  return (
    <PageContainer>
      <PageHeader
        title={d.name}
        breadcrumbs={[{ label: 'Devices', href: '/devices' }, { label: d.code }]}
        meta={<><StatusBadge kind="connectivity" value={d.status} /><StatusBadge kind="active" value={d.isActive} /></>}
        actions={
          <>
            <Link href={`/?plantId=${d.plant.id}&deviceId=${d.id}`} className={buttonClasses()}>
              <ChartLine className="size-3.5" aria-hidden /> Monitor
            </Link>
            {canManage && <Button icon={<Pencil className="size-3.5" />} onClick={() => setEditing(true)}>Edit</Button>}
            {canManage && remote && <Button icon={<KeyRound className="size-3.5" />} onClick={() => setConfirmRotate(true)}>Rotate credentials</Button>}
            {canManage && <ActivationButton resource="devices" id={d.id} isActive={d.isActive} name={d.name} invalidate={[qk.devices.root, ['telemetry'], ['dashboard']]} />}
          </>
        }
      />
      <div className="flex flex-col gap-5">
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <Card title="Status">
            <DescriptionList
              columns={1}
              items={[
                { label: 'Connectivity', value: <StatusBadge kind="connectivity" value={d.status} /> },
                { label: 'Last seen', value: <LastSeen at={d.lastSeenAt} /> },
                { label: 'Status since', value: formatDateTime(d.statusChangedAt) },
                { label: 'Offline after', value: `${formatDuration(d.effectiveOfflineTimeoutSeconds)}${d.offlineTimeoutSeconds == null ? ' (platform default)' : ''}` },
                { label: 'Data collection', value: <CollectionControl device={d} canChange={canManage} onChanged={onCollectionChanged} /> },
                ...(remote
                  ? [{ label: 'Credentials issued', value: formatDateTime(d.credentialsIssuedAt) }]
                  : [{ label: 'Collector', value: <CollectorStatusBadge /> }]),
              ]}
            />
          </Card>
          <Card title="Details" className="lg:col-span-2">
            <DescriptionList
              items={[
                { label: 'Code', value: <span className="font-mono">{d.code}</span> },
                { label: 'Type', value: DEVICE_TYPE_LABELS[d.type] },
                { label: 'Protocol', value: PROTOCOL_LABELS[d.protocol] },
                { label: 'Plant', value: <Link className="text-accent hover:underline" href={`/plants/${d.plant.id}`}>{d.plant.name}</Link> },
                { label: 'Manufacturer', value: d.manufacturer ?? '—' },
                { label: 'Model', value: d.model ?? '—' },
                { label: 'Serial number', value: d.serialNumber ?? '—' },
                { label: 'Description', value: d.description ?? '—' },
                ...metadata.map(([k, v]) => ({ label: k, value: <span className="font-mono text-sm break-all">{v}</span> })),
              ]}
            />
          </Card>
        </div>
        <DeviceConfigCard deviceId={d.id} />
        <DeviceConnection device={d} canTest={canManage} />
        <Card title="Latest values" description="Snapshot plus live updates. Values turn stale after three missed polls or when the device goes offline.">
          <DeviceLatest deviceId={d.id} />
        </Card>
        <Card bodyClassName="p-0">
          <Tabs
            tabs={[
              { value: 'tags', label: `Tags (${d.tagCount})`, content: <DeviceTags device={d} canManage={canManage} /> },
              { value: 'events', label: 'Connectivity', content: <ConnectivityEvents filter={{ deviceId: d.id }} /> },
            ]}
          />
        </Card>
      </div>
      {canManage && (
        <>
          <DeviceFormModal open={editing} onOpenChange={setEditing} device={d} onCollectionChanged={onCollectionChanged} />
          {remote && (
          <ConfirmDialog
            open={confirmRotate}
            onOpenChange={setConfirmRotate}
            title={`Rotate credentials for ${d.name}?`}
            description="A new password is generated and the current one stops working immediately. The device stays disconnected until its agent is configured with the new password."
            confirmLabel="Rotate credentials"
            tone="danger"
            onConfirm={async () => {
              const r = await rotate.mutateAsync(undefined);
              rotate.reset();
              setIssued(r);
            }}
          />
          )}
        </>
      )}
      <CredentialsDialog credentials={issued?.credentials ?? null} device={issued?.device ?? d} onClose={() => setIssued(null)} />
    </PageContainer>
  );
}
