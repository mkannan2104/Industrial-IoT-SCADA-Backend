import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface MetricBreakdown {
  label: string;
  value: number;
  tone: 'online' | 'offline' | 'unknown' | 'neutral';
}

const toneDot: Record<MetricBreakdown['tone'], string> = {
  online: 'bg-online',
  offline: 'bg-offline',
  unknown: 'bg-unknown',
  neutral: 'bg-text-subtle',
};

export function MetricCard({ label, value, icon, hint, breakdown, className }: {
  label: string;
  value: ReactNode;
  icon?: ReactNode;
  hint?: ReactNode;
  breakdown?: MetricBreakdown[];
  className?: string;
}) {
  return (
    <div className={cn('rounded-lg border border-border bg-surface p-4 shadow-sm', className)}>
      <div className="flex items-center justify-between text-sm text-text-muted">
        <span>{label}</span>
        {icon && <span className="text-text-subtle">{icon}</span>}
      </div>
      <div className="tabular mt-2 text-2xl font-semibold text-text">{value}</div>
      {breakdown && (
        <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-sm text-text-muted">
          {breakdown.map((b) => (
            <li key={b.label} className="inline-flex items-center gap-1.5">
              <span className={cn('size-1.5 rounded-full', toneDot[b.tone])} aria-hidden />
              <span className="tabular">{b.value}</span> {b.label}
            </li>
          ))}
        </ul>
      )}
      {hint && <p className="mt-2 text-sm text-text-subtle">{hint}</p>}
    </div>
  );
}
