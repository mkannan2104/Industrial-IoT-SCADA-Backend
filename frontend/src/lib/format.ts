import type { TagDataType } from '@industrix/contracts';

const dateTimeFmt = new Intl.DateTimeFormat('en-GB', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
const timeFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const shortFmt = new Intl.DateTimeFormat('en-GB', { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Stored timestamps are UTC ISO strings; they are displayed in the browser's local time zone. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : dateTimeFmt.format(d).replace(',', '');
}

export function formatTime(value: string | number | Date): string {
  return timeFmt.format(new Date(value));
}

export function formatShortDateTime(value: string | number | Date): string {
  return shortFmt.format(new Date(value)).replace(',', '');
}

export function timeZoneLabel(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function formatRelative(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return 'never';
  const diff = Math.round((now - new Date(iso).getTime()) / 1000);
  if (diff < 0) return 'just now';
  if (diff < 60) return `${diff} s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)} h ago`;
  return `${Math.floor(diff / 86_400)} d ago`;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86_400)} d`;
}

const intFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export function formatInteger(n: number): string {
  return intFmt.format(n);
}

export interface ValueFormat {
  dataType: TagDataType;
  decimals?: number | null;
  unit?: string | null;
}

/** Formats a reading according to its tag: booleans as On/Off, numbers with the tag's decimals. */
export function formatValue(value: number | null | undefined, fmt: ValueFormat, withUnit = true): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  if (fmt.dataType === 'BOOLEAN') return value >= 0.5 ? 'On' : 'Off';
  const decimals = fmt.dataType === 'INTEGER' ? 0 : (fmt.decimals ?? defaultDecimals(value));
  const text = new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value);
  return withUnit && fmt.unit ? `${text} ${fmt.unit}` : text;
}

function defaultDecimals(value: number): number {
  const abs = Math.abs(value);
  if (abs >= 1000) return 0;
  if (abs >= 100) return 1;
  if (abs >= 1) return 2;
  return 3;
}

export function formatBucket(seconds: number | null): string {
  return seconds === null ? 'raw samples' : `${formatDuration(seconds)} buckets`;
}
