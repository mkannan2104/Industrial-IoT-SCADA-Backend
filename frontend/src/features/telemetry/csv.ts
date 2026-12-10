import type { HistoryResponse } from '@industrix/contracts';

function cell(v: unknown): string {
  if (v === undefined || v === null) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One row per point, long format, so series with different timestamps stay exact. */
export function historyToCsv(h: HistoryResponse): string {
  const lines = [['tag_key', 'tag_name', 'unit', 'time_utc', 'value', 'min', 'max', 'count', 'quality'].join(',')];
  for (const s of h.series) {
    for (const p of s.points) {
      lines.push([s.key, s.name, s.unit, p.t, p.v, p.min, p.max, p.count, p.q].map(cell).join(','));
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function downloadText(filename: string, text: string, type = 'text/csv;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export interface SeriesStats {
  min: number | null;
  max: number | null;
  avg: number | null;
  count: number;
}

/** Min/max over the returned points (bucket extremes when aggregated); average weighted by bucket counts. */
export function seriesStats(points: HistoryResponse['series'][number]['points']): SeriesStats {
  if (points.length === 0) return { min: null, max: null, avg: null, count: 0 };
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let n = 0;
  for (const p of points) {
    min = Math.min(min, p.min ?? p.v);
    max = Math.max(max, p.max ?? p.v);
    const c = p.count ?? 1;
    sum += p.v * c;
    n += c;
  }
  return { min, max, avg: n ? sum / n : null, count: n };
}
