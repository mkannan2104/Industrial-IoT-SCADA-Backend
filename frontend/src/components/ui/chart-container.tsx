import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { EmptyState } from './states';

/** Fixed-height frame for charts with a consistent header and empty state. */
export function ChartContainer({ title, meta, empty, emptyText = 'No readings in this range', height = 320, children, className }: {
  title?: ReactNode;
  meta?: ReactNode;
  empty?: boolean;
  emptyText?: string;
  height?: number;
  children: ReactNode;
  className?: string;
}) {
  return (
    <figure className={cn('rounded-lg border border-border bg-surface shadow-sm', className)}>
      {(title || meta) && (
        <figcaption className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
          <span className="text-base font-medium text-text">{title}</span>
          <span className="text-sm text-text-subtle">{meta}</span>
        </figcaption>
      )}
      <div style={{ height }} className="px-2 py-3">
        {empty ? <EmptyState title={emptyText} className="h-full py-0" /> : children}
      </div>
    </figure>
  );
}
