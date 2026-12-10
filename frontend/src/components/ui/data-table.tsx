'use client';

import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Skeleton } from './states';

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Present when the column can be sorted server-side. */
  sortKey?: string;
  align?: 'left' | 'right';
  className?: string;
}

export interface SortState {
  sortBy: string;
  sortOrder: 'asc' | 'desc';
}

export interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[] | undefined;
  rowKey: (row: T) => string;
  loading?: boolean;
  sort?: SortState;
  onSortChange?: (sort: SortState) => void;
  onRowClick?: (row: T) => void;
  empty?: ReactNode;
  caption?: string;
}

export function DataTable<T>({ columns, rows, rowKey, loading, sort, onSortChange, onRowClick, empty, caption }: DataTableProps<T>) {
  function toggle(sortKey: string) {
    if (!onSortChange) return;
    const order = sort?.sortBy === sortKey && sort.sortOrder === 'asc' ? 'desc' : 'asc';
    onSortChange({ sortBy: sortKey, sortOrder: order });
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-base">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr className="border-b border-border bg-surface-muted">
            {columns.map((c) => {
              const active = sort?.sortBy === c.sortKey;
              return (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={active ? (sort?.sortOrder === 'asc' ? 'ascending' : 'descending') : undefined}
                  className={cn('h-9 whitespace-nowrap px-4 text-sm font-medium text-text-muted', c.align === 'right' ? 'text-right' : 'text-left')}
                >
                  {c.sortKey && onSortChange ? (
                    <button type="button" onClick={() => toggle(c.sortKey!)} className="inline-flex items-center gap-1 hover:text-text">
                      {c.header}
                      {active ? (
                        sort?.sortOrder === 'asc' ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />
                      ) : (
                        <ArrowUpDown className="size-3 opacity-40" aria-hidden />
                      )}
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {loading && !rows
            ? Array.from({ length: 5 }, (_, i) => (
                <tr key={i} className="border-b border-border">
                  {columns.map((c) => (
                    <td key={c.key} className="px-4 py-2.5">
                      <Skeleton className="h-4 w-full max-w-40" />
                    </td>
                  ))}
                </tr>
              ))
            : rows?.map((row) => (
                <tr
                  key={rowKey(row)}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  onKeyDown={onRowClick ? (e) => e.key === 'Enter' && e.target === e.currentTarget && onRowClick(row) : undefined}
                  tabIndex={onRowClick ? 0 : undefined}
                  className={cn('border-b border-border last:border-b-0', onRowClick && 'cursor-pointer hover:bg-surface-muted focus-visible:bg-surface-muted')}
                >
                  {columns.map((c) => (
                    <td key={c.key} className={cn('px-4 py-2.5 align-middle text-text', c.align === 'right' && 'tabular text-right', c.className)}>
                      {c.cell(row)}
                    </td>
                  ))}
                </tr>
              ))}
        </tbody>
      </table>
      {!loading && rows && rows.length === 0 && empty}
    </div>
  );
}
