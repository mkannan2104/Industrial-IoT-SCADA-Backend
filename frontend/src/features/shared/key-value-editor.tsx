'use client';

import { Plus, Trash2 } from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';

export interface KeyValueRow {
  key: string;
  value: string;
}

export function toRows(record: Record<string, string | number | boolean> | undefined): KeyValueRow[] {
  return Object.entries(record ?? {}).map(([key, value]) => ({ key, value: String(value) }));
}

/** Rows → record. With `typed`, numeric and boolean literals keep their type (protocol config). */
export function toRecord(rows: KeyValueRow[], typed: true): Record<string, string | number | boolean>;
export function toRecord(rows: KeyValueRow[], typed?: false): Record<string, string>;
export function toRecord(rows: KeyValueRow[], typed = false): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const { key, value } of rows) {
    const k = key.trim();
    if (!k) continue;
    if (typed) {
      const v = value.trim();
      if (v === 'true' || v === 'false') out[k] = v === 'true';
      else if (v !== '' && /^-?\d+(\.\d+)?$/.test(v)) out[k] = Number(v);
      else out[k] = value;
    } else out[k] = value;
  }
  return out;
}

/** Returns a message for duplicate keys or values without a key, or null. */
export function validateRows(rows: KeyValueRow[]): string | null {
  const seen = new Set<string>();
  for (const { key, value } of rows) {
    const k = key.trim();
    if (!k && value.trim()) return 'Every value needs a key';
    if (k && seen.has(k)) return `Duplicate key "${k}"`;
    if (k.length > 64) return `Key "${k.slice(0, 16)}…" is longer than 64 characters`;
    if (value.length > 256) return `Value of "${k}" is longer than 256 characters`;
    seen.add(k);
  }
  if (seen.size > 32) return 'At most 32 entries';
  return null;
}

export function KeyValueEditor({ rows, onChange, keyPlaceholder = 'key', valuePlaceholder = 'value', addLabel = 'Add entry', label }: {
  rows: KeyValueRow[];
  onChange: (rows: KeyValueRow[]) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  addLabel?: string;
  label: string;
}) {
  const id = useId();
  const update = (i: number, patch: Partial<KeyValueRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="flex flex-col gap-2" role="group" aria-label={label}>
      {rows.length === 0 && <p className="text-sm text-text-subtle">No entries.</p>}
      {rows.map((r, i) => (
        <div key={i} className="flex items-center gap-2">
          <Input aria-label={`${label} key ${i + 1}`} id={`${id}-k${i}`} placeholder={keyPlaceholder} value={r.key} onChange={(e) => update(i, { key: e.target.value })} className="font-mono" />
          <Input aria-label={`${label} value ${i + 1}`} placeholder={valuePlaceholder} value={r.value} onChange={(e) => update(i, { value: e.target.value })} />
          <IconButton label={`Remove ${r.key || 'entry'}`} icon={<Trash2 className="size-3.5" />} onClick={() => onChange(rows.filter((_, j) => j !== i))} />
        </div>
      ))}
      <div>
        <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={() => onChange([...rows, { key: '', value: '' }])} disabled={rows.length >= 32}>
          {addLabel}
        </Button>
      </div>
    </div>
  );
}
