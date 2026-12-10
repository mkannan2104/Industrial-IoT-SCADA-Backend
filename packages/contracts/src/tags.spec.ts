import { describe, expect, it } from 'vitest';
import { createTagSchema, evaluateLimits, staleAfterMs, validateTagLimits } from './tags.js';

const base = {
  deviceId: '6f1c1a52-0f3a-4f8e-9a51-6f0d3c7c2a11',
  key: 'voltage',
  name: 'Voltage L1',
  dataType: 'FLOAT' as const,
  pollingIntervalMs: 1000,
};

describe('tag limit validation', () => {
  it('accepts ordered thresholds inside the range', () => {
    expect(
      validateTagLimits({ dataType: 'FLOAT', rangeMin: 0, rangeMax: 300, alarmLow: 200, warnLow: 210, warnHigh: 245, alarmHigh: 255 }),
    ).toEqual([]);
  });

  it('rejects inverted ranges and unordered thresholds', () => {
    const issues = validateTagLimits({ dataType: 'FLOAT', rangeMin: 10, rangeMax: 5, warnLow: 50, warnHigh: 40 });
    expect(issues.map((i) => i.path)).toEqual(expect.arrayContaining(['rangeMax', 'warnHigh']));
  });

  it('rejects thresholds outside the engineering range', () => {
    expect(validateTagLimits({ dataType: 'FLOAT', rangeMin: 0, rangeMax: 100, alarmHigh: 150 })).toHaveLength(1);
  });

  it('rejects limits and units on boolean tags', () => {
    const issues = validateTagLimits({ dataType: 'BOOLEAN', unit: 'V', warnHigh: 1 });
    expect(issues).toHaveLength(2);
  });

  it('requires integer limits for integer tags', () => {
    expect(validateTagLimits({ dataType: 'INTEGER', rangeMin: 0.5 })[0]?.path).toBe('rangeMin');
  });

  it('surfaces cross-field issues through the create schema', () => {
    const res = createTagSchema.safeParse({ ...base, rangeMin: 5, rangeMax: 1 });
    expect(res.success).toBe(false);
    expect(createTagSchema.safeParse({ ...base, key: 'bad key' }).success).toBe(false);
    expect(createTagSchema.safeParse(base).success).toBe(true);
  });
});

describe('limit evaluation and staleness', () => {
  it('classifies values against thresholds', () => {
    const t = { alarmLow: 10, warnLow: 20, warnHigh: 80, alarmHigh: 90 };
    expect(evaluateLimits(50, t)).toBe('NORMAL');
    expect(evaluateLimits(85, t)).toBe('WARN_HIGH');
    expect(evaluateLimits(95, t)).toBe('ALARM_HIGH');
    expect(evaluateLimits(5, t)).toBe('ALARM_LOW');
    expect(evaluateLimits(15, t)).toBe('WARN_LOW');
  });

  it('uses three polling intervals with a 15 second floor', () => {
    expect(staleAfterMs(1000)).toBe(15_000);
    expect(staleAfterMs(60_000)).toBe(180_000);
  });
});
