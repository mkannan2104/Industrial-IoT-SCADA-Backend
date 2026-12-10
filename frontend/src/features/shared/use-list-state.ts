'use client';

import { useCallback, useState } from 'react';
import type { SortState } from '@/components/ui/data-table';

export type ListParams = { page: number; pageSize: number; search?: string; sortBy: string; sortOrder: 'asc' | 'desc' } & Record<string, string | number | undefined>;

/** State for a paginated, filterable, sortable list. Changing a filter returns to page 1. */
export function useListState(initial: Partial<ListParams> & { sortBy: string }) {
  const [params, setParams] = useState<ListParams>({ page: 1, pageSize: 20, sortOrder: 'asc', ...initial } as ListParams);
  const setFilter = useCallback((key: string, value: string | undefined) => setParams((p) => ({ ...p, [key]: value || undefined, page: 1 })), []);
  const setPage = useCallback((page: number) => setParams((p) => ({ ...p, page })), []);
  const setSort = useCallback((s: SortState) => setParams((p) => ({ ...p, ...s, page: 1 })), []);
  return { params, setFilter, setPage, setSort, sort: { sortBy: params.sortBy, sortOrder: params.sortOrder } as SortState };
}
