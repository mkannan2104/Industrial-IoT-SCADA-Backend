import { describe, expect, it, vi } from 'vitest';
import type { TelemetryUpdateEvent } from '@industrix/contracts';
import { LiveTelemetryStore } from './live-store';

const event = (seq: number, readings: [string, number, string][]): TelemetryUpdateEvent => ({
  plantId: 'p1',
  seq,
  emittedAt: new Date().toISOString(),
  readings: readings.map(([tagId, value, ts]) => ({ tagId, deviceId: 'd1', value, quality: 'GOOD', ts })),
});

describe('LiveTelemetryStore', () => {
  it('applies batches in sequence order and drops duplicates or older batches', () => {
    const s = new LiveTelemetryStore();
    expect(s.apply(event(1, [['t1', 1, '2026-12-10T12:00:00Z']]))).toBe(true);
    expect(s.apply(event(3, [['t1', 3, '2026-12-10T12:00:02Z']]))).toBe(true);
    expect(s.apply(event(2, [['t1', 2, '2026-12-10T12:00:01Z']]))).toBe(false);
    expect(s.apply(event(3, [['t1', 9, '2026-12-10T12:00:09Z']]))).toBe(false);
    expect(s.getLatest('t1')?.value).toBe(3);
    expect(s.getSeries('t1').map((p) => p.v)).toEqual([1, 3]);
  });

  it('accepts a restarted sequence after resetSequence()', () => {
    const s = new LiveTelemetryStore();
    s.apply(event(50, [['t1', 1, '2026-12-10T12:00:00Z']]));
    expect(s.apply(event(1, [['t1', 2, '2026-12-10T12:00:01Z']]))).toBe(false);
    s.resetSequence();
    expect(s.apply(event(1, [['t1', 2, '2026-12-10T12:00:01Z']]))).toBe(true);
    expect(s.getLatest('t1')?.value).toBe(2);
  });

  it('ignores readings older than the current latest value', () => {
    const s = new LiveTelemetryStore();
    s.apply(event(1, [['t1', 5, '2026-12-10T12:00:05Z']]));
    s.apply(event(2, [['t1', 4, '2026-12-10T12:00:04Z'], ['t2', 7, '2026-12-10T12:00:04Z']]));
    expect(s.getLatest('t1')?.value).toBe(5);
    expect(s.getLatest('t2')?.value).toBe(7);
  });

  it('notifies subscribers only when something changed', () => {
    const s = new LiveTelemetryStore();
    const listener = vi.fn();
    s.subscribe(listener);
    s.apply(event(1, [['t1', 1, '2026-12-10T12:00:00Z']]));
    s.apply(event(2, [['t1', 0, '2026-12-10T11:00:00Z']]));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(s.getVersion()).toBe(1);
  });
});
