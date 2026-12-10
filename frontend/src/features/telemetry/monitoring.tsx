'use client';

import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { MAX_HISTORY_TAGS, type HistoryResponse, type LatestReadingDto } from '@industrix/contracts';
import { SERIES_COLORS, TimeSeriesChart, type ChartSeries } from '@/components/charts/time-series-chart';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Card } from '@/components/ui/card';
import { ChartContainer } from '@/components/ui/chart-container';
import { Checkbox } from '@/components/ui/checkbox';
import { FormField } from '@/components/ui/form-field';
import { Select } from '@/components/ui/select';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { StatusBadge } from '@/components/ui/status-badge';
import { useNow } from '@/hooks/use-now';
import { useLiveVersion, usePlantRooms, useRealtimeStatus } from '@/hooks/use-realtime';
import { replaceUrlParams, useUrlParam } from '@/hooks/use-url-param';
import { api } from '@/lib/api';
import { timeZoneLabel } from '@/lib/format';
import { liveTelemetry } from '@/lib/live-store';
import { qk } from '@/lib/query-keys';
import { LastSeen } from '../shared/last-seen';
import { useDeviceOptions, usePlantOptions } from '../shared/options';
import { LatestValuesGrid } from './latest-values';

const WINDOW_MS = 15 * 60_000;

function LiveChart({ readings, tagIds }: { readings: LatestReadingDto[]; tagIds: string[] }) {
  useLiveVersion();
  const now = useNow(2_000);
  // The seed window is fixed when the selection changes; live readings extend it from there.
  const [seedTo] = useState(() => Date.now());
  const params = { tagIds: tagIds.join(','), from: new Date(seedTo - WINDOW_MS).toISOString(), to: new Date(seedTo).toISOString(), resolution: 'raw' };
  const seed = useQuery({
    queryKey: qk.history(params),
    queryFn: ({ signal }) => api.get<HistoryResponse>('/telemetry/history', params, signal),
    enabled: tagIds.length > 0,
    staleTime: Infinity,
  });

  const series: ChartSeries[] = useMemo(() => {
    const from = now - WINDOW_MS;
    return tagIds.map((id, i) => {
      const r = readings.find((x) => x.tagId === id);
      const seeded = seed.data?.series.find((s) => s.tagId === id)?.points.map((p) => ({ t: Date.parse(p.t), v: p.v })) ?? [];
      const lastSeed = seeded.at(-1)?.t ?? 0;
      const live = liveTelemetry.getSeries(id).filter((p) => p.t > lastSeed).map((p) => ({ t: p.t, v: p.v }));
      return {
        id,
        name: r ? `${r.name}${r.unit ? ` (${r.unit})` : ''}` : id,
        unit: r?.unit ?? null,
        color: SERIES_COLORS[i % SERIES_COLORS.length]!,
        step: r?.dataType === 'BOOLEAN',
        points: [...seeded, ...live].filter((p) => p.t >= from),
      };
    });
    // liveTelemetry is mutable; `now` ticks to pick up new points.
  }, [tagIds, readings, seed.data, now]);

  const empty = series.every((s) => s.points.length === 0);
  const truncated = seed.data?.series.some((s) => s.truncated);

  if (seed.isError) return <ErrorState error={seed.error} onRetry={() => void seed.refetch()} title="Could not load recent history" />;
  return (
    <ChartContainer
      title="Last 15 minutes"
      meta={`${timeZoneLabel()}${truncated ? ' · seed truncated' : ''}`}
      empty={!seed.isLoading && empty}
      emptyText="No readings in the last 15 minutes for the selected tags"
    >
      {seed.isLoading ? <LoadingState label="Loading recent readings" /> : <TimeSeriesChart series={series} domain={[now - WINDOW_MS, now]} />}
    </ChartContainer>
  );
}

export function Monitoring() {
  const urlPlant = useUrlParam('plantId');
  const urlDevice = useUrlParam('deviceId');
  const [plantChoice, setPlantChoice] = useState<string | null>(null);
  const [deviceChoice, setDeviceChoice] = useState<string | null>(null);
  const [tagChoice, setTagChoice] = useState<string[] | null>(null);
  const realtimeStatus = useRealtimeStatus();

  const plants = usePlantOptions(true);
  const plantId = plantChoice ?? urlPlant ?? plants.plants[0]?.id ?? '';
  const devices = useDeviceOptions({ plantId }, !!plantId);
  const deviceId = deviceChoice ?? (plantChoice === null ? urlDevice : null) ?? devices.devices[0]?.id ?? '';
  const device = devices.devices.find((d) => d.id === deviceId);
  usePlantRooms(plantId ? [plantId] : []);

  const latestParams = { deviceId };
  const latest = useQuery({
    queryKey: qk.latest(latestParams),
    queryFn: ({ signal }) => api.get<LatestReadingDto[]>('/telemetry/latest', latestParams, signal),
    enabled: !!deviceId,
  });
  const readings = useMemo(() => latest.data ?? [], [latest.data]);
  const selected = tagChoice ?? readings.filter((r) => r.dataType !== 'BOOLEAN').slice(0, 4).map((r) => r.tagId);

  const choosePlant = (id: string) => {
    setPlantChoice(id);
    setDeviceChoice(null);
    setTagChoice(null);
    replaceUrlParams({ plantId: id, deviceId: null });
  };
  const chooseDevice = (id: string) => {
    setDeviceChoice(id);
    setTagChoice(null);
    replaceUrlParams({ plantId, deviceId: id });
  };
  const toggleTag = (id: string, on: boolean) => {
    const next = on ? [...selected, id] : selected.filter((x) => x !== id);
    setTagChoice(next.slice(0, MAX_HISTORY_TAGS));
  };

  return (
    <PageContainer>
      <PageHeader
        title="Live monitoring"
        description="Current values and the last 15 minutes of a device. Read-only: this console never writes to equipment."
        meta={realtimeStatus !== 'connected' && <span className="text-sm text-warn">Live updates paused — reconnecting</span>}
      />
      <Card>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <FormField label="Plant" htmlFor="mon-plant">
            <Select id="mon-plant" placeholder={plants.isLoading ? 'Loading…' : 'Select a plant'} options={plants.options} value={plantId} onChange={(e) => choosePlant(e.target.value)} />
          </FormField>
          <FormField label="Device" htmlFor="mon-device">
            <Select id="mon-device" placeholder={devices.isLoading ? 'Loading…' : 'Select a device'} options={devices.options} value={deviceId} onChange={(e) => chooseDevice(e.target.value)} disabled={!plantId} />
          </FormField>
          {device && (
            <div className="flex flex-col gap-1 sm:col-span-2">
              <span className="text-sm font-medium text-text-muted">Device status</span>
              <div className="flex flex-wrap items-center gap-2 text-base">
                <StatusBadge kind="connectivity" value={device.status} />
                <span className="text-text-muted">last seen</span>
                <LastSeen at={device.lastSeenAt} />
              </div>
            </div>
          )}
        </div>
      </Card>

      <div className="mt-5 flex flex-col gap-5">
        {plants.isError ? (
          <ErrorState error={plants.error} onRetry={() => void plants.refetch()} />
        ) : !plants.isLoading && plants.plants.length === 0 ? (
          <Card><EmptyState title="No plants available" description="You need access to an active plant to monitor equipment." /></Card>
        ) : !deviceId ? (
          !devices.isLoading && <Card><EmptyState title="No devices in this plant" description="Add a device and its tags to start monitoring." /></Card>
        ) : latest.isError ? (
          <ErrorState error={latest.error} onRetry={() => void latest.refetch()} />
        ) : !latest.data ? (
          <LoadingState label="Loading latest values" />
        ) : readings.length === 0 ? (
          <Card><EmptyState title="No active tags on this device" description="Define tags for the values this device publishes." /></Card>
        ) : (
          <>
            <Card title="Trend tags" description={`Select up to ${MAX_HISTORY_TAGS} tags to plot.`}>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                {readings.map((r) => (
                  <Checkbox
                    key={r.tagId}
                    id={`mon-tag-${r.tagId}`}
                    checked={selected.includes(r.tagId)}
                    disabled={!selected.includes(r.tagId) && selected.length >= MAX_HISTORY_TAGS}
                    onCheckedChange={(on) => toggleTag(r.tagId, on)}
                    label={`${r.name}${r.unit ? ` (${r.unit})` : ''}`}
                  />
                ))}
              </div>
            </Card>
            {selected.length > 0 ? (
              <LiveChart key={`${deviceId}:${selected.join(',')}`} readings={readings} tagIds={selected} />
            ) : (
              <Card><EmptyState title="No tags selected" description="Select tags above to plot their trend." /></Card>
            )}
            <section aria-labelledby="latest-heading">
              <h2 id="latest-heading" className="mb-3 text-lg font-semibold text-text">Latest values</h2>
              <LatestValuesGrid readings={readings} />
            </section>
          </>
        )}
      </div>
    </PageContainer>
  );
}
