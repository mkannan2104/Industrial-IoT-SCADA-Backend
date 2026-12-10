import { describe, expect, it } from 'vitest';
import type { DashboardSummaryDto, PlantSummary } from '@industrix/contracts';
import { mergePlantSummary } from '../dashboard/merge';
import { toRecord, toRows, validateRows } from './key-value-editor';

describe('key/value editor helpers', () => {
  it('keeps numbers and booleans typed for protocol settings', () => {
    const rows = [{ key: 'host', value: '10.0.0.5' }, { key: 'port', value: '502' }, { key: 'tls', value: 'false' }, { key: ' ', value: '' }];
    expect(toRecord(rows, true)).toEqual({ host: '10.0.0.5', port: 502, tls: false });
    expect(toRecord(rows)).toEqual({ host: '10.0.0.5', port: '502', tls: 'false' });
    expect(toRows({ port: 502 })).toEqual([{ key: 'port', value: '502' }]);
  });

  it('rejects duplicate keys and values without keys', () => {
    expect(validateRows([{ key: 'a', value: '1' }, { key: 'a', value: '2' }])).toBe('Duplicate key "a"');
    expect(validateRows([{ key: '', value: 'x' }])).toBe('Every value needs a key');
    expect(validateRows([{ key: 'a', value: '1' }])).toBeNull();
  });
});

describe('mergePlantSummary', () => {
  const counts = (online: number, offline: number) => ({ total: online + offline, online, offline, unknown: 0 });
  const plant = (id: string, online: number, generatedAt: string) => ({
    plantId: id,
    gateways: counts(online, 0),
    devices: counts(online, 1),
    activeTags: 2,
    generatedAt,
  });
  const dto = {
    plants: { total: 2, active: 2 },
    gateways: counts(3, 0),
    devices: counts(3, 2),
    activeTags: 4,
    perPlant: [plant('a', 1, '2026-12-10T12:00:00Z'), plant('b', 2, '2026-12-10T12:00:00Z')],
  } as unknown as DashboardSummaryDto;

  it('replaces the plant entry and recomputes fleet totals', () => {
    const next = mergePlantSummary(dto, plant('a', 4, '2026-12-10T12:00:10Z') as unknown as PlantSummary);
    expect(next.gateways.online).toBe(6);
    expect(next.devices.offline).toBe(2);
  });

  it('ignores summaries older than the cached one and unknown plants', () => {
    expect(mergePlantSummary(dto, plant('a', 9, '2026-12-10T11:59:00Z') as unknown as PlantSummary)).toBe(dto);
    expect(mergePlantSummary(dto, plant('zzz', 9, '2026-12-10T13:00:00Z') as unknown as PlantSummary)).toBe(dto);
  });
});
