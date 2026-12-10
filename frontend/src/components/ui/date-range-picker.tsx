'use client';

import { useId } from 'react';
import { cn } from '@/lib/cn';
import { controlClasses } from './field-styles';

export interface DateRange {
  from: Date;
  to: Date;
}

export const QUICK_RANGES = [
  { label: '15m', ms: 15 * 60_000 },
  { label: '1h', ms: 3_600_000 },
  { label: '6h', ms: 6 * 3_600_000 },
  { label: '24h', ms: 86_400_000 },
  { label: '7d', ms: 7 * 86_400_000 },
] as const;

/** Formats a Date for <input type="datetime-local"> in the browser's local time. */
export function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function DateRangePicker({ value, onChange, className }: { value: DateRange; onChange: (r: DateRange) => void; className?: string }) {
  const id = useId();
  return (
    <div className={cn('flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end', className)}>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-from`} className="text-sm font-medium text-text-muted">
          From
        </label>
        <input
          id={`${id}-from`}
          type="datetime-local"
          className={cn(controlClasses, 'w-52')}
          value={toLocalInput(value.from)}
          onChange={(e) => e.target.value && onChange({ ...value, from: new Date(e.target.value) })}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-to`} className="text-sm font-medium text-text-muted">
          To
        </label>
        <input
          id={`${id}-to`}
          type="datetime-local"
          className={cn(controlClasses, 'w-52')}
          value={toLocalInput(value.to)}
          onChange={(e) => e.target.value && onChange({ ...value, to: new Date(e.target.value) })}
        />
      </div>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Quick ranges">
        {QUICK_RANGES.map((q) => (
          <button
            key={q.label}
            type="button"
            onClick={() => {
              const to = new Date();
              onChange({ from: new Date(to.getTime() - q.ms), to });
            }}
            className="h-8 shrink-0 whitespace-nowrap rounded-md border border-border-strong bg-surface px-2.5 text-sm text-text-muted hover:bg-surface-sunken hover:text-text"
          >
            Last {q.label}
          </button>
        ))}
      </div>
    </div>
  );
}
