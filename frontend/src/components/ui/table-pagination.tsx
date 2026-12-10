import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { PageMeta } from '@industrix/contracts';
import { IconButton } from './icon-button';

export function TablePagination({ meta, onPageChange }: { meta: PageMeta | undefined; onPageChange: (page: number) => void }) {
  if (!meta || meta.total === 0) return null;
  const from = (meta.page - 1) * meta.pageSize + 1;
  const to = Math.min(meta.total, meta.page * meta.pageSize);
  return (
    <nav aria-label="Pagination" className="flex items-center justify-between border-t border-border px-4 py-2 text-sm text-text-muted">
      <span className="tabular">
        {from}–{to} of {meta.total}
      </span>
      <div className="flex items-center gap-1">
        <span className="tabular mr-2">
          Page {meta.page} of {meta.totalPages}
        </span>
        <IconButton size="sm" label="Previous page" icon={<ChevronLeft className="size-4" />} disabled={meta.page <= 1} onClick={() => onPageChange(meta.page - 1)} />
        <IconButton size="sm" label="Next page" icon={<ChevronRight className="size-4" />} disabled={meta.page >= meta.totalPages} onClick={() => onPageChange(meta.page + 1)} />
      </div>
    </nav>
  );
}
