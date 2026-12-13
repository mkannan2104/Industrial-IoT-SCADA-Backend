'use client';

import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { describeTagSource, tagSourceRequired, type DeviceConfigDto, type DeviceConfigTag } from '@industrix/contracts';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable } from '@/components/ui/data-table';
import { DescriptionList } from '@/components/ui/description-list';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { PROTOCOL_LABELS } from '../shared/labels';

interface ConfigWarning {
  key: string;
  message: string;
}

/** True when the collector or agent will poll the tag: protocols that need a source skip tags that are not mapped. */
export function isPlanned(config: DeviceConfigDto, tag: DeviceConfigTag): boolean {
  return config.isActive && config.protocolConfig !== null && (tag.source !== null || !tagSourceRequired(config.protocol));
}

/** What the collector or agent skips or must not do: deactivated device, incomplete settings, unmapped tags. */
export function configWarnings(config: DeviceConfigDto): ConfigWarning[] {
  const reader = config.collection === 'PLATFORM' ? 'the collector' : 'the agent';
  const warnings: ConfigWarning[] = [];
  if (!config.isActive) warnings.push({ key: 'inactive', message: `the device is deactivated — ${reader} does not poll it` });
  if (config.protocolConfig === null) warnings.push({ key: 'settings', message: `protocol settings incomplete — ${reader} does not poll this device` });
  if (tagSourceRequired(config.protocol)) {
    for (const t of config.tags) {
      if (t.source === null) warnings.push({ key: `tag:${t.key}`, message: `tag ${t.key} is not mapped — ${reader} skips it` });
    }
  }
  return warnings;
}

/**
 * Read-only view of the configuration the platform collector or the remote agent polls with (protocol settings and
 * active tags with their sources), with what it will skip. Lives under the devices query root, so device and tag changes in the
 * console refresh it; the button refetches on demand.
 */
export function DeviceConfigCard({ deviceId }: { deviceId: string }) {
  const q = useQuery({
    queryKey: qk.devices.config(deviceId),
    queryFn: ({ signal }) => api.get<DeviceConfigDto>(`/devices/${deviceId}/config`, undefined, signal),
  });

  const refresh = (
    <Button size="sm" icon={<RefreshCw className="size-3.5" aria-hidden />} loading={q.isFetching} onClick={() => void q.refetch()}>
      Refresh
    </Button>
  );

  let body: ReactNode;
  if (q.isError) {
    body = <ErrorState error={q.error} onRetry={() => void q.refetch()} title="Could not load the device configuration" className="py-6" />;
  } else if (!q.data) {
    body = <LoadingState label="Loading configuration" className="py-6" />;
  } else {
    const config = q.data;
    const planned = config.tags.filter((t) => isPlanned(config, t));
    const warnings = configWarnings(config);
    body = (
      <div className="flex flex-col gap-4">
        <DescriptionList
          columns={2}
          items={[
            { label: 'Version', value: <span className="font-mono" title={config.version}>{config.version.slice(0, 12)}</span> },
            { label: 'Generated', value: formatDateTime(config.generatedAt) },
            { label: 'Protocol', value: PROTOCOL_LABELS[config.protocol] },
            { label: 'Read by', value: config.collection === 'PLATFORM' ? 'Platform collector' : 'Remote agent' },
            { label: 'Planned tags', value: <span className="tabular">{planned.length} of {config.tags.length}</span> },
          ]}
        />
        {warnings.length > 0 && (
          <div className="rounded-md border border-warn/40 bg-warn-soft px-3 py-2.5">
            <p className="flex items-center gap-2 text-sm font-medium text-text">
              <AlertTriangle className="size-4 shrink-0 text-warn" aria-hidden />
              {warnings.length === 1 ? '1 item needs attention' : `${warnings.length} items need attention`}
            </p>
            <ul aria-label="Configuration warnings" className="mt-1.5 flex flex-col gap-1 text-sm text-text">
              {warnings.map((w) => (
                <li key={w.key} className="break-words">{w.message}</li>
              ))}
            </ul>
          </div>
        )}
        <DataTable
          caption="Planned tags"
          rows={planned}
          rowKey={(t) => t.key}
          empty={<p className="px-4 py-4 text-sm text-text-muted">No tags are planned for polling.</p>}
          columns={[
            { key: 'key', header: 'Key', cell: (t) => <span className="font-mono text-sm">{t.key}</span> },
            { key: 'source', header: 'Source', cell: (t) => <span className="font-mono text-sm text-text-muted">{describeTagSource(config.protocol, t.source)}</span> },
            { key: 'poll', header: 'Polling', align: 'right', cell: (t) => <span className="tabular">{t.pollingIntervalMs} ms</span> },
          ]}
        />
      </div>
    );
  }

  return (
    <Card
      title="Device configuration"
      description={
        !q.data
          ? 'Protocol settings and active tags the device is polled with.'
          : q.data.collection === 'REMOTE_AGENT'
            ? "The device's remote agent downloads this configuration and is notified over MQTT when it changes."
            : 'The platform collector polls the device with this configuration and is notified over MQTT when it changes.'
      }
      actions={refresh}
    >
      {body}
    </Card>
  );
}
