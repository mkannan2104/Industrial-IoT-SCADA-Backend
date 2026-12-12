'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { tagSourceRequired, type GatewayConfigDto } from '@industrix/contracts';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DescriptionList } from '@/components/ui/description-list';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { useDeviceOptions } from '../shared/options';

interface ConfigWarning {
  key: string;
  deviceCode: string;
  /** Tag key when the warning is about a tag. */
  tagKey?: string;
  message: string;
}

/** Devices and tags the gateway skips: incomplete device settings and unmapped Modbus/OPC UA tags. */
export function configWarnings(config: GatewayConfigDto): ConfigWarning[] {
  const warnings: ConfigWarning[] = [];
  for (const d of config.devices) {
    if (d.protocolConfig === null) {
      warnings.push({ key: `device:${d.code}`, deviceCode: d.code, message: 'settings incomplete — the gateway skips this device' });
    }
    if (!tagSourceRequired(d.protocol)) continue;
    for (const t of d.tags) {
      if (t.source === null) warnings.push({ key: `tag:${d.code}:${t.key}`, deviceCode: d.code, tagKey: t.key, message: 'not mapped — the gateway skips this tag' });
    }
  }
  return warnings;
}

/**
 * The configuration the gateway downloads (active devices with their settings, active tags with their sources),
 * with what the gateway will skip. Lives under the gateways query root, so device, tag and gateway changes in the
 * console and gateway status events refresh it; the button refetches on demand.
 */
export function GatewayConfigCard({ gatewayId }: { gatewayId: string }) {
  const q = useQuery({
    queryKey: qk.gateways.config(gatewayId),
    queryFn: ({ signal }) => api.get<GatewayConfigDto>(`/gateways/${gatewayId}/config`, undefined, signal),
  });
  // Device pages are addressed by id; the configuration lists devices by code.
  const devices = useDeviceOptions({ gatewayId });
  const deviceIds = new Map(devices.devices.map((d) => [d.code, d.id]));

  const refresh = (
    <Button size="sm" icon={<RefreshCw className="size-3.5" aria-hidden />} loading={q.isFetching} onClick={() => void q.refetch()}>
      Refresh
    </Button>
  );

  let body: ReactNode;
  if (q.isError) {
    body = <ErrorState error={q.error} onRetry={() => void q.refetch()} title="Could not load the gateway configuration" className="py-6" />;
  } else if (!q.data) {
    body = <LoadingState label="Loading configuration" className="py-6" />;
  } else {
    const config = q.data;
    const tagCount = config.devices.reduce((n, d) => n + d.tags.length, 0);
    const warnings = configWarnings(config);
    body = (
      <div className="flex flex-col gap-4">
        <DescriptionList
          columns={2}
          items={[
            { label: 'Version', value: <span className="font-mono" title={config.version}>{config.version.slice(0, 12)}</span> },
            { label: 'Generated', value: formatDateTime(config.generatedAt) },
            { label: 'Devices', value: <span className="tabular">{config.devices.length}</span> },
            { label: 'Tags', value: <span className="tabular">{tagCount}</span> },
          ]}
        />
        {warnings.length > 0 && (
          <div className="rounded-md border border-warn/40 bg-warn-soft px-3 py-2.5">
            <p className="flex items-center gap-2 text-sm font-medium text-text">
              <AlertTriangle className="size-4 shrink-0 text-warn" aria-hidden />
              {warnings.length === 1 ? '1 item is skipped by the gateway' : `${warnings.length} items are skipped by the gateway`}
            </p>
            <ul aria-label="Configuration warnings" className="mt-1.5 flex flex-col gap-1 text-sm text-text">
              {warnings.map((w) => {
                const id = deviceIds.get(w.deviceCode);
                const name = w.tagKey ? `Tag ${w.tagKey} on ${w.deviceCode}` : `Device ${w.deviceCode}`;
                return (
                  <li key={w.key} className="break-words">
                    {id ? (
                      <Link className="font-mono text-accent hover:underline" href={`/devices/${id}`}>{name}</Link>
                    ) : (
                      <span className="font-mono">{name}</span>
                    )}
                    : {w.message}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    );
  }

  return (
    <Card
      title="Gateway configuration"
      description="Gateways download this configuration and are notified over MQTT when it changes."
      actions={refresh}
    >
      {body}
    </Card>
  );
}
