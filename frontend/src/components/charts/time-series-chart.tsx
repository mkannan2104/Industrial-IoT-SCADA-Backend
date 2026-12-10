'use client';

import { Area, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatShortDateTime, formatTime } from '@/lib/format';

export interface ChartPoint {
  t: number;
  v: number;
  min?: number;
  max?: number;
}

export interface ChartSeries {
  id: string;
  name: string;
  unit: string | null;
  color: string;
  points: ChartPoint[];
  /** Boolean tags render as steps. */
  step?: boolean;
}

export const SERIES_COLORS = Array.from({ length: 8 }, (_, i) => `var(--ix-chart-${i + 1})`);

/**
 * Multi-series time chart. Every series carries its own timestamps, so tags with different sampling rates
 * are drawn faithfully. Aggregated series show their min–max envelope behind the average line.
 */
/** Fills its parent by default (e.g. a ChartContainer); pass a CSS length to size it explicitly. */
export function TimeSeriesChart({ series, domain, height = '100%', longRange = false }: {
  series: ChartSeries[];
  domain: [number, number];
  height?: string;
  longRange?: boolean;
}) {
  const fmt = longRange ? formatShortDateTime : formatTime;
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--ix-border)" strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={domain}
            allowDataOverflow
            tickFormatter={(t: number) => fmt(t)}
            stroke="var(--ix-text-subtle)"
            fontSize={12}
            minTickGap={48}
          />
          <YAxis stroke="var(--ix-text-subtle)" fontSize={12} width={56} domain={['auto', 'auto']} />
          <Tooltip
            labelFormatter={(t) => formatShortDateTime(Number(t))}
            contentStyle={{ background: 'var(--ix-surface)', border: '1px solid var(--ix-border)', borderRadius: 6, fontSize: 12 }}
            formatter={(value, name) => {
              const s = series.find((x) => String(name).startsWith(x.name));
              const v = Array.isArray(value) ? value.map((x) => Number(x).toPrecision(5)).join(' – ') : Number(value).toPrecision(6);
              return [`${v}${s?.unit ? ` ${s.unit}` : ''}`, name];
            }}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          {series.map((s) =>
            s.points.some((p) => p.min !== undefined && p.max !== undefined) ? (
              <Area
                key={`${s.id}-band`}
                data={s.points}
                dataKey={(p: ChartPoint) => [p.min, p.max]}
                name={`${s.name} min–max`}
                legendType="none"
                stroke="none"
                fill={s.color}
                fillOpacity={0.12}
                isAnimationActive={false}
              />
            ) : null,
          )}
          {series.map((s) => (
            <Line
              key={s.id}
              data={s.points}
              dataKey="v"
              name={s.name}
              type={s.step ? 'stepAfter' : 'linear'}
              stroke={s.color}
              strokeWidth={1.5}
              dot={false}
              isAnimationActive={false}
              connectNulls={false}
            />
          ))}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
