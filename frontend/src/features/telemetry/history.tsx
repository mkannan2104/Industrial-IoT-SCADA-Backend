'use client';

import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { AlertTriangle, Download, Search, X } from 'lucide-react';
import { MAX_HISTORY_RANGE_DAYS, MAX_HISTORY_TAGS, type HistoryResponse, type TagDto } from '@industrix/contracts';
import { SERIES_COLORS, TimeSeriesChart, type ChartSeries } from '@/components/charts/time-series-chart';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ChartContainer } from '@/components/ui/chart-container';
import { Checkbox } from '@/components/ui/checkbox';
import { DataTable } from '@/components/ui/data-table';
import { DateRangePicker, type DateRange } from '@/components/ui/date-range-picker';
import { FormError, FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { Badge } from '@/components/ui/status-badge';
import { api } from '@/lib/api';
import { formatBucket, formatInteger, formatValue, timeZoneLabel } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { useDeviceOptions, usePlantOptions, useTagOptions } from '../shared/options';
import { downloadText, historyToCsv, seriesStats } from './csv';

interface Applied {
  tagIds: string[];
  from: string;
  to: string;
}

export function validateRange(r: DateRange): string | null {
  if (Number.isNaN(r.from.getTime()) || Number.isNaN(r.to.getTime())) return 'Enter a valid start and end time';
  if (r.from >= r.to) return 'The end must be after the start';
  if (r.to.getTime() - r.from.getTime() > MAX_HISTORY_RANGE_DAYS * 86_400_000) return `The range can be at most ${MAX_HISTORY_RANGE_DAYS} days`;
  return null;
}

export function History() {
  const [plantId, setPlantId] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<TagDto[]>([]);
  const [range, setRange] = useState<DateRange>(() => ({ from: new Date(Date.now() - 3_600_000), to: new Date() }));
  const [applied, setApplied] = useState<Applied | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const plants = usePlantOptions();
  const devices = useDeviceOptions({ plantId: plantId || undefined });
  const tags = useTagOptions({ plantId: plantId || undefined, deviceId: deviceId || undefined });
  const visibleTags = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return tags.tags.filter((t) => !f || t.key.toLowerCase().includes(f) || t.name.toLowerCase().includes(f) || t.device.code.toLowerCase().includes(f));
  }, [tags.tags, filter]);

  const params = applied ? { tagIds: applied.tagIds.join(','), from: applied.from, to: applied.to } : undefined;
  const q = useQuery({
    queryKey: qk.history(params),
    queryFn: ({ signal }) => api.get<HistoryResponse>('/telemetry/history', params, signal),
    enabled: !!applied,
  });

  const toggle = (t: TagDto, on: boolean) => setSelected((s) => (on ? [...s, t].slice(0, MAX_HISTORY_TAGS) : s.filter((x) => x.id !== t.id)));

  const load = () => {
    setFormError(null);
    if (selected.length === 0) return setFormError('Select at least one tag');
    const err = validateRange(range);
    if (err) return setFormError(err);
    setApplied({ tagIds: selected.map((t) => t.id), from: range.from.toISOString(), to: range.to.toISOString() });
  };

  const chartSeries: ChartSeries[] = (q.data?.series ?? []).map((s, i) => ({
    id: s.tagId,
    name: `${s.name}${s.unit ? ` (${s.unit})` : ''}`,
    unit: s.unit,
    color: SERIES_COLORS[i % SERIES_COLORS.length]!,
    step: s.dataType === 'BOOLEAN',
    points: s.points.map((p) => ({ t: Date.parse(p.t), v: p.v, min: p.min, max: p.max })),
  }));
  const tagById = new Map(selected.map((t) => [t.id, t]));
  const longRange = !!q.data && Date.parse(q.data.to) - Date.parse(q.data.from) > 86_400_000;

  return (
    <PageContainer>
      <PageHeader title="History" description={`Trends of up to ${MAX_HISTORY_TAGS} tags over up to ${MAX_HISTORY_RANGE_DAYS} days. Long ranges are aggregated into time buckets.`} />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[22rem_1fr]">
        <Card title="Tags" description={`${selected.length} of ${MAX_HISTORY_TAGS} selected`}>
          <div className="flex flex-col gap-3">
            <FormField label="Plant" htmlFor="hist-plant">
              <Select id="hist-plant" placeholder="All plants" options={plants.options} value={plantId} onChange={(e) => { setPlantId(e.target.value); setDeviceId(''); }} />
            </FormField>
            <FormField label="Device" htmlFor="hist-device">
              <Select id="hist-device" placeholder="All devices" options={devices.options} value={deviceId} onChange={(e) => setDeviceId(e.target.value)} />
            </FormField>
            <FormField label="Filter" htmlFor="hist-filter">
              <Input id="hist-filter" placeholder="Key, name or device" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </FormField>
            {selected.length > 0 && (
              <ul className="flex flex-wrap gap-1.5" aria-label="Selected tags">
                {selected.map((t) => (
                  <li key={t.id} className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-sunken py-0.5 pl-2.5 pr-1 text-sm">
                    <span className="font-mono">{t.device.code}.{t.key}</span>
                    <button type="button" aria-label={`Remove ${t.key}`} className="rounded-full p-0.5 text-text-subtle hover:bg-surface hover:text-text" onClick={() => toggle(t, false)}>
                      <X className="size-3" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="max-h-72 overflow-y-auto rounded-md border border-border">
              {tags.isError ? (
                <ErrorState error={tags.error} onRetry={() => void tags.refetch()} />
              ) : tags.isLoading ? (
                <LoadingState label="Loading tags" />
              ) : visibleTags.length === 0 ? (
                <EmptyState title="No tags" description="No active tags match." />
              ) : (
                <ul className="divide-y divide-border">
                  {visibleTags.map((t) => {
                    const on = selected.some((s) => s.id === t.id);
                    return (
                      <li key={t.id} className="px-3 py-1.5">
                        <Checkbox
                          id={`hist-tag-${t.id}`}
                          checked={on}
                          disabled={!on && selected.length >= MAX_HISTORY_TAGS}
                          onCheckedChange={(v) => toggle(t, v)}
                          label={`${t.device.code} · ${t.name}${t.unit ? ` (${t.unit})` : ''}`}
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </Card>

        <div className="flex min-w-0 flex-col gap-5">
          <Card>
            <div className="flex flex-col gap-3 xl:flex-row xl:flex-wrap xl:items-end xl:justify-between">
              <DateRangePicker value={range} onChange={setRange} className="min-w-0" />
              <div className="flex shrink-0 gap-2">
                <Button variant="primary" icon={<Search className="size-3.5" />} onClick={load} loading={q.isFetching}>Show history</Button>
                <Button
                  icon={<Download className="size-3.5" />}
                  disabled={!q.data || q.data.series.every((s) => s.points.length === 0)}
                  onClick={() => q.data && downloadText(`industrix-history-${q.data.from.slice(0, 16).replace(/[:T]/g, '')}.csv`, historyToCsv(q.data))}
                >
                  Export CSV
                </Button>
              </div>
            </div>
            {formError && <div className="mt-2"><FormError message={formError} /></div>}
            <p className="mt-2 text-sm text-text-subtle">Times shown in {timeZoneLabel()}; CSV export uses UTC.</p>
          </Card>

          {!applied ? (
            <Card><EmptyState title="Choose tags and a time range" description="Then select Show history." /></Card>
          ) : q.isError ? (
            <ErrorState error={q.error} onRetry={() => void q.refetch()} />
          ) : !q.data ? (
            <LoadingState label="Loading history" />
          ) : (
            <>
              {q.data.series.some((s) => s.truncated) && (
                <div role="status" className="flex items-start gap-2 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-base">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
                  Some series hit the raw sample limit and are truncated. Narrow the time range to see every sample.
                </div>
              )}
              <ChartContainer
                title="Trend"
                meta={<span className="inline-flex items-center gap-2"><Badge tone="info" dot={false}>{q.data.mode === 'raw' ? 'Raw' : 'Aggregated'}</Badge>{formatBucket(q.data.bucketSeconds)}</span>}
                empty={chartSeries.every((s) => s.points.length === 0)}
                height="26rem"
              >
                <TimeSeriesChart series={chartSeries} domain={[Date.parse(q.data.from), Date.parse(q.data.to)]} longRange={longRange} />
              </ChartContainer>
              <Card title="Statistics" bodyClassName="p-0">
                <DataTable
                  caption="Series statistics"
                  rows={q.data.series}
                  rowKey={(s) => s.tagId}
                  columns={[
                    { key: 'tag', header: 'Tag', cell: (s) => <span><span className="font-medium">{s.name}</span> <span className="font-mono text-sm text-text-subtle">{tagById.get(s.tagId)?.device.code ?? ''}.{s.key}</span></span> },
                    { key: 'min', header: 'Min', align: 'right', cell: (s) => formatValue(seriesStats(s.points).min, { dataType: s.dataType, unit: s.unit, decimals: tagById.get(s.tagId)?.decimals }) },
                    { key: 'avg', header: 'Average', align: 'right', cell: (s) => s.dataType === 'BOOLEAN' ? '—' : formatValue(seriesStats(s.points).avg, { dataType: 'FLOAT', unit: s.unit, decimals: tagById.get(s.tagId)?.decimals }) },
                    { key: 'max', header: 'Max', align: 'right', cell: (s) => formatValue(seriesStats(s.points).max, { dataType: s.dataType, unit: s.unit, decimals: tagById.get(s.tagId)?.decimals }) },
                    { key: 'n', header: 'Samples', align: 'right', cell: (s) => formatInteger(seriesStats(s.points).count) },
                    { key: 'points', header: 'Points', align: 'right', cell: (s) => formatInteger(s.points.length) },
                  ]}
                />
              </Card>
            </>
          )}
        </div>
      </div>
    </PageContainer>
  );
}
