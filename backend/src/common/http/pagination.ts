import type { PageMeta, Paginated } from '@industrix/contracts';

export function pageArgs(q: { page: number; pageSize: number }): { skip: number; take: number } {
  return { skip: (q.page - 1) * q.pageSize, take: q.pageSize };
}

export function paginated<T>(data: T[], total: number, q: { page: number; pageSize: number }): Paginated<T> {
  const meta: PageMeta = {
    page: q.page,
    pageSize: q.pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / q.pageSize)),
  };
  return { data, meta };
}

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
