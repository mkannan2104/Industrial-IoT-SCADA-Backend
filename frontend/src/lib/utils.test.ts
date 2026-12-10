import { describe, expect, it } from 'vitest';
import { formatBucket, formatDuration, formatRelative, formatValue } from './format';
import { can } from './permissions';
import { liveState } from './staleness';

describe('liveState', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  it('is NO_DATA without a timestamp', () => {
    expect(liveState({ ts: null, staleAfterMs: 15_000, now })).toBe('NO_DATA');
  });
  it('is LIVE within the threshold and STALE beyond it', () => {
    expect(liveState({ ts: '2026-12-10T11:59:50Z', staleAfterMs: 15_000, deviceStatus: 'ONLINE', now })).toBe('LIVE');
    expect(liveState({ ts: '2026-12-10T11:59:40Z', staleAfterMs: 15_000, deviceStatus: 'ONLINE', now })).toBe('STALE');
  });
  it('is STALE whenever the device is not online, even for a fresh value', () => {
    expect(liveState({ ts: '2026-12-10T11:59:59Z', staleAfterMs: 15_000, deviceStatus: 'OFFLINE', now })).toBe('STALE');
    expect(liveState({ ts: '2026-12-10T11:59:59Z', staleAfterMs: 15_000, deviceStatus: 'UNKNOWN', now })).toBe('STALE');
  });
});

describe('format', () => {
  it('formats values by data type, decimals and unit', () => {
    expect(formatValue(230.456, { dataType: 'FLOAT', decimals: 1, unit: 'V' })).toBe('230.5 V');
    expect(formatValue(1234.6, { dataType: 'INTEGER', unit: 'pcs' })).toBe('1,235 pcs');
    expect(formatValue(1, { dataType: 'BOOLEAN' })).toBe('On');
    expect(formatValue(0, { dataType: 'BOOLEAN' })).toBe('Off');
    expect(formatValue(null, { dataType: 'FLOAT' })).toBe('—');
    expect(formatValue(12.5, { dataType: 'FLOAT', decimals: 2, unit: 'kW' }, false)).toBe('12.50');
  });
  it('formats relative times and durations', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    expect(formatRelative(null, now)).toBe('never');
    expect(formatRelative('2026-12-10T11:59:30Z', now)).toBe('30 s ago');
    expect(formatRelative('2026-12-10T11:30:00Z', now)).toBe('30 min ago');
    expect(formatRelative('2026-12-10T09:00:00Z', now)).toBe('3 h ago');
    expect(formatRelative('2026-12-10T12:00:05Z', now)).toBe('just now');
    expect(formatDuration(45)).toBe('45 s');
    expect(formatDuration(300)).toBe('5 min');
    expect(formatBucket(null)).toBe('raw samples');
    expect(formatBucket(60)).toBe('1 min buckets');
  });
});

describe('permissions', () => {
  const base = { id: 'u', email: 'x@y.z', fullName: 'X', plantIds: [] };
  it('grants management only to administrators', () => {
    expect(can({ ...base, role: 'ADMIN', plantIds: null }, 'users:manage')).toBe(true);
    expect(can({ ...base, role: 'OPERATOR' }, 'users:manage')).toBe(false);
    expect(can({ ...base, role: 'OPERATOR' }, 'gateways:manage')).toBe(false);
    expect(can(null, 'audit:view')).toBe(false);
  });
});
