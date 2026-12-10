import { describe, expect, it } from 'vitest';
import type { HistoryResponse, LatestReadingDto } from '@industrix/contracts';
import { historyToCsv, seriesStats } from './csv';
import { mergeLatest } from './merge-latest';
import { validateRange } from './history';

const reading: LatestReadingDto = {
  tagId: 't1',
  key: 'voltage',
  name: 'Voltage',
  unit: 'V',
  dataType: 'FLOAT',
  decimals: 1,
  warnLow: 210,
  warnHigh: 250,
  alarmLow: 200,
  alarmHigh: 260,
  staleAfterMs: 15_000,
  device: { id: 'd1', code: 'EM-01', name: 'Meter', status: 'ONLINE' },
  gatewayId: 'g1',
  plantId: 'p1',
  value: 230,
  quality: 'GOOD',
  ts: '2026-12-10T12:00:00Z',
  receivedAt: '2026-12-10T12:00:00Z',
};
const now = Date.parse('2026-12-10T12:00:05Z');

describe('mergeLatest', () => {
  it('prefers a newer socket reading and evaluates thresholds', () => {
    const v = mergeLatest(reading, { tagId: 't1', deviceId: 'd1', value: 255, quality: 'UNCERTAIN', ts: '2026-12-10T12:00:04Z' }, now);
    expect(v.value).toBe(255);
    expect(v.quality).toBe('UNCERTAIN');
    expect(v.limit).toBe('WARN_HIGH');
    expect(v.state).toBe('LIVE');
  });

  it('keeps the snapshot when the socket reading is older', () => {
    const v = mergeLatest(reading, { tagId: 't1', deviceId: 'd1', value: 100, quality: 'GOOD', ts: '2026-12-10T11:00:00Z' }, now);
    expect(v.value).toBe(230);
    expect(v.limit).toBe('NORMAL');
  });

  it('reports NO_DATA and no limit for a tag that never reported, and STALE for an offline device', () => {
    expect(mergeLatest({ ...reading, value: null, ts: null, quality: null }, undefined, now)).toMatchObject({ state: 'NO_DATA', limit: null });
    expect(mergeLatest({ ...reading, device: { ...reading.device, status: 'OFFLINE' } }, undefined, now).state).toBe('STALE');
    expect(mergeLatest({ ...reading, value: 195 }, undefined, now).limit).toBe('ALARM_LOW');
  });
});

describe('history helpers', () => {
  const h: HistoryResponse = {
    from: '2026-12-10T00:00:00Z',
    to: '2026-12-10T01:00:00Z',
    mode: 'aggregate',
    bucketSeconds: 60,
    series: [
      {
        tagId: 't1',
        key: 'temp',
        name: 'Temp, "inlet"',
        unit: '°C',
        dataType: 'FLOAT',
        truncated: false,
        points: [
          { t: '2026-12-10T00:00:00Z', v: 10, min: 8, max: 12, count: 2 },
          { t: '2026-12-10T00:01:00Z', v: 20, min: 19, max: 25, count: 2 },
        ],
      },
    ],
  };

  it('exports long-format CSV with escaping', () => {
    const lines = historyToCsv(h).trim().split('\r\n');
    expect(lines[0]).toBe('tag_key,tag_name,unit,time_utc,value,min,max,count,quality');
    expect(lines[1]).toBe('temp,"Temp, ""inlet""",°C,2026-12-10T00:00:00Z,10,8,12,2,');
    expect(lines).toHaveLength(3);
  });

  it('computes min/max from bucket extremes and a count-weighted average', () => {
    expect(seriesStats(h.series[0]!.points)).toEqual({ min: 8, max: 25, avg: 15, count: 4 });
    expect(seriesStats([])).toEqual({ min: null, max: null, avg: null, count: 0 });
  });

  it('validates ranges', () => {
    const d = (s: string) => new Date(s);
    expect(validateRange({ from: d('2026-12-10T01:00:00Z'), to: d('2026-12-10T00:00:00Z') })).toMatch(/after the start/);
    expect(validateRange({ from: d('2026-10-01T00:00:00Z'), to: d('2026-12-10T00:00:00Z') })).toMatch(/at most 31 days/);
    expect(validateRange({ from: d('2026-12-09T00:00:00Z'), to: d('2026-12-10T00:00:00Z') })).toBeNull();
  });
});
