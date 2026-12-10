import { describe, expect, it } from 'vitest';
import { coerceValue, validateReadings, type TagRule } from './reading-validator.js';

const tag = (over: Partial<TagRule> & { key: string }): TagRule => ({
  id: `id-${over.key}`,
  dataType: 'FLOAT',
  rangeMin: null,
  rangeMax: null,
  isActive: true,
  ...over,
});

const tags = new Map<string, TagRule>([
  ['voltage', tag({ key: 'voltage', rangeMin: 0, rangeMax: 500 })],
  ['count', tag({ key: 'count', dataType: 'INTEGER' })],
  ['breaker', tag({ key: 'breaker', dataType: 'BOOLEAN' })],
  ['legacy', tag({ key: 'legacy', isActive: false })],
]);

const now = new Date('2026-12-10T10:00:00.000Z');
const window = { now, maxAgeSeconds: 3600, maxFutureSkewSeconds: 60 };
const msgTs = '2026-12-10T09:59:59.000Z';

describe('coerceValue', () => {
  it('maps booleans to 0/1 and accepts 0/1 numbers for boolean tags', () => {
    expect(coerceValue('BOOLEAN', true)).toBe(1);
    expect(coerceValue('BOOLEAN', false)).toBe(0);
    expect(coerceValue('BOOLEAN', 1)).toBe(1);
    expect(coerceValue('BOOLEAN', 2)).toBeNull();
  });

  it('rejects non-integers for integer tags and booleans for numeric tags', () => {
    expect(coerceValue('INTEGER', 3)).toBe(3);
    expect(coerceValue('INTEGER', 3.5)).toBeNull();
    expect(coerceValue('INTEGER', 2 ** 60)).toBeNull();
    expect(coerceValue('FLOAT', true)).toBeNull();
    expect(coerceValue('FLOAT', Number.NaN)).toBeNull();
  });
});

describe('validateReadings', () => {
  it('accepts valid readings and converts offsets to UTC', () => {
    const { accepted, rejected } = validateReadings(
      [{ tag: 'voltage', value: 230.5, quality: 'GOOD', ts: '2026-12-10T15:29:00+05:30' }],
      msgTs,
      tags,
      window,
    );
    expect(rejected).toEqual([]);
    expect(accepted).toEqual([{ tagId: 'id-voltage', value: 230.5, quality: 'GOOD', time: new Date('2026-12-10T09:59:00.000Z') }]);
  });

  it('defaults the reading timestamp to the message timestamp', () => {
    const { accepted } = validateReadings([{ tag: 'count', value: 7, quality: 'UNCERTAIN' }], msgTs, tags, window);
    expect(accepted[0]?.time.toISOString()).toBe(msgTs);
    expect(accepted[0]?.quality).toBe('UNCERTAIN');
  });

  it('rejects unknown, inactive, mistyped and out-of-range readings individually', () => {
    const { accepted, rejected } = validateReadings(
      [
        { tag: 'unknown', value: 1, quality: 'GOOD' },
        { tag: 'legacy', value: 1, quality: 'GOOD' },
        { tag: 'count', value: 1.5, quality: 'GOOD' },
        { tag: 'voltage', value: 900, quality: 'GOOD' },
        { tag: 'breaker', value: true, quality: 'GOOD' },
      ],
      msgTs,
      tags,
      window,
    );
    expect(rejected).toEqual([
      { tag: 'unknown', reason: 'UNKNOWN_TAG' },
      { tag: 'legacy', reason: 'INACTIVE_TAG' },
      { tag: 'count', reason: 'TYPE_MISMATCH' },
      { tag: 'voltage', reason: 'OUT_OF_RANGE' },
    ]);
    expect(accepted).toHaveLength(1);
    expect(accepted[0]?.value).toBe(1);
  });

  it('rejects stale and future timestamps', () => {
    const { rejected } = validateReadings(
      [
        { tag: 'voltage', value: 1, quality: 'GOOD', ts: '2026-12-10T08:00:00Z' },
        { tag: 'voltage', value: 1, quality: 'GOOD', ts: '2026-12-10T10:05:00Z' },
      ],
      msgTs,
      tags,
      window,
    );
    expect(rejected.map((r) => r.reason)).toEqual(['TIMESTAMP_TOO_OLD', 'TIMESTAMP_IN_FUTURE']);
  });

  it('drops duplicate (tag, timestamp) pairs inside one message', () => {
    const { accepted, rejected } = validateReadings(
      [
        { tag: 'voltage', value: 1, quality: 'GOOD' },
        { tag: 'voltage', value: 2, quality: 'GOOD' },
      ],
      msgTs,
      tags,
      window,
    );
    expect(accepted).toHaveLength(1);
    expect(rejected).toEqual([{ tag: 'voltage', reason: 'DUPLICATE_IN_MESSAGE' }]);
  });
});
