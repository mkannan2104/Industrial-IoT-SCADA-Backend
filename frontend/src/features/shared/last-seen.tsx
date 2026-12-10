'use client';

import { Tooltip } from '@/components/ui/tooltip';
import { useNow } from '@/hooks/use-now';
import { formatDateTime, formatRelative } from '@/lib/format';

export function LastSeen({ at }: { at: string | null }) {
  const now = useNow();
  if (!at) return <span className="text-text-subtle">never</span>;
  return (
    <Tooltip content={formatDateTime(at)}>
      <span className="tabular whitespace-nowrap">{formatRelative(at, now)}</span>
    </Tooltip>
  );
}
