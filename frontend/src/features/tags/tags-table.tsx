'use client';

import { Pencil } from 'lucide-react';
import { describeTagSource, tagSourceRequired, type TagDto } from '@industrix/contracts';
import { DataTable, type SortState } from '@/components/ui/data-table';
import { IconButton } from '@/components/ui/icon-button';
import { Badge, StatusBadge } from '@/components/ui/status-badge';
import type { ReactNode } from 'react';
import { DATA_TYPE_LABELS } from '../shared/labels';
import { tagLimitsSummary } from '../shared/resource-tables';
import { TagActivationMenu } from './tag-activation';

/** Where the device agent reads the tag; a Modbus/OPC UA tag without a source cannot be polled. */
export function TagSourceCell({ tag }: { tag: Pick<TagDto, 'source' | 'device'> }) {
  if (!tag.source && tagSourceRequired(tag.device.protocol)) {
    return <span title="The device agent cannot poll this tag until its source is set"><Badge tone="warn">Not mapped</Badge></span>;
  }
  const text = describeTagSource(tag.device.protocol, tag.source);
  return <span title={text} className="block max-w-64 truncate font-mono text-sm text-text-muted">{text}</span>;
}

export function TagsTable({ rows, loading, empty, sort, onSortChange, onEdit, showDevice = true, canManage }: {
  rows: TagDto[] | undefined;
  loading: boolean;
  empty: ReactNode;
  sort?: SortState;
  onSortChange?: (s: SortState) => void;
  onEdit: (t: TagDto) => void;
  showDevice?: boolean;
  canManage: boolean;
}) {
  return (
    <DataTable
      caption="Tags"
      rows={rows}
      loading={loading}
      rowKey={(t) => t.id}
      sort={sort}
      onSortChange={onSortChange}
      empty={empty}
      columns={[
        { key: 'key', header: 'Key', sortKey: 'key', cell: (t) => <span className="font-mono text-sm">{t.key}</span> },
        { key: 'name', header: 'Name', sortKey: 'name', cell: (t) => <span className="font-medium">{t.name}</span> },
        ...(showDevice ? [{ key: 'device', header: 'Device', cell: (t: TagDto) => <span className="font-mono text-sm">{t.device.code}</span> }, { key: 'plant', header: 'Plant', cell: (t: TagDto) => t.plant.name }] : []),
        { key: 'type', header: 'Type', cell: (t) => DATA_TYPE_LABELS[t.dataType] },
        { key: 'source', header: 'Source', cell: (t) => <TagSourceCell tag={t} /> },
        { key: 'unit', header: 'Unit', cell: (t) => t.unit ?? '—' },
        { key: 'poll', header: 'Polling', align: 'right', cell: (t) => <span className="tabular">{t.pollingIntervalMs} ms</span> },
        { key: 'limits', header: 'Thresholds', cell: (t) => <span className="tabular text-sm text-text-muted">{tagLimitsSummary(t)}</span> },
        { key: 'active', header: 'State', cell: (t) => <StatusBadge kind="active" value={t.isActive} /> },
        ...(canManage
          ? [{
              key: 'actions',
              header: <span className="sr-only">Actions</span>,
              align: 'right' as const,
              cell: (t: TagDto) => (
                <div className="flex justify-end gap-1">
                  <IconButton size="sm" label={`Edit ${t.key}`} icon={<Pencil className="size-3.5" />} onClick={() => onEdit(t)} />
                  <TagActivationMenu tag={t} />
                </div>
              ),
            }]
          : []),
      ]}
    />
  );
}
