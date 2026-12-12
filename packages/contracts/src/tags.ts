import { z } from 'zod';
import { codeSchema, descriptionSchema, nameSchema, paginationQuerySchema, queryBoolean } from './common.js';
import { TAG_DATA_TYPES, type DeviceProtocol, type TagDataType } from './enums.js';
import { tagSourceTransportSchema, type TagSource } from './tag-sources.js';

const finite = z.number().finite();

export const tagConfigShape = {
  key: codeSchema,
  name: nameSchema,
  description: descriptionSchema.optional(),
  dataType: z.enum(TAG_DATA_TYPES),
  unit: z.string().trim().max(32).optional(),
  pollingIntervalMs: z.number().int().min(100, 'Must be at least 100 ms').max(3_600_000, 'Must be at most 1 hour'),
  decimals: z.number().int().min(0).max(9).optional(),
  rangeMin: finite.optional(),
  rangeMax: finite.optional(),
  alarmLow: finite.optional(),
  warnLow: finite.optional(),
  warnHigh: finite.optional(),
  alarmHigh: finite.optional(),
  /** Where the value comes from on the device; validated against the device protocol (see tag-sources.ts). */
  source: tagSourceTransportSchema.optional(),
};

export interface TagLimits {
  dataType: TagDataType;
  unit?: string | null;
  rangeMin?: number | null;
  rangeMax?: number | null;
  alarmLow?: number | null;
  warnLow?: number | null;
  warnHigh?: number | null;
  alarmHigh?: number | null;
}

export interface TagConfigIssue {
  path: keyof TagLimits;
  message: string;
}

const LIMIT_FIELDS = ['rangeMin', 'rangeMax', 'alarmLow', 'warnLow', 'warnHigh', 'alarmHigh'] as const;

/**
 * Cross-field validation of a tag's engineering range and thresholds.
 * Shared by the create schema, the update service (after merging with stored values) and the UI.
 */
export function validateTagLimits(t: TagLimits): TagConfigIssue[] {
  const issues: TagConfigIssue[] = [];
  const v = (k: (typeof LIMIT_FIELDS)[number]) => (t[k] === null || t[k] === undefined ? undefined : t[k]);

  if (t.dataType === 'BOOLEAN') {
    for (const k of LIMIT_FIELDS) {
      if (v(k) !== undefined) issues.push({ path: k, message: 'Not applicable to boolean tags' });
    }
    if (t.unit) issues.push({ path: 'unit', message: 'Not applicable to boolean tags' });
    return issues;
  }

  const rangeMin = v('rangeMin');
  const rangeMax = v('rangeMax');
  if (rangeMin !== undefined && rangeMax !== undefined && rangeMin >= rangeMax) {
    issues.push({ path: 'rangeMax', message: 'Range maximum must be greater than range minimum' });
  }
  if (t.dataType === 'INTEGER') {
    for (const k of LIMIT_FIELDS) {
      const x = v(k);
      if (x !== undefined && !Number.isInteger(x)) issues.push({ path: k, message: 'Must be an integer for integer tags' });
    }
  }
  // Thresholds must be ordered: alarmLow <= warnLow < warnHigh <= alarmHigh.
  const ordered: [(typeof LIMIT_FIELDS)[number], (typeof LIMIT_FIELDS)[number], boolean][] = [
    ['alarmLow', 'warnLow', false],
    ['warnLow', 'warnHigh', true],
    ['warnHigh', 'alarmHigh', false],
    ['alarmLow', 'alarmHigh', true],
    ['alarmLow', 'warnHigh', true],
    ['warnLow', 'alarmHigh', true],
  ];
  for (const [lo, hi, strict] of ordered) {
    const a = v(lo);
    const b = v(hi);
    if (a !== undefined && b !== undefined && (strict ? a >= b : a > b)) {
      issues.push({ path: hi, message: `Must be ${strict ? 'greater than' : 'at least'} ${lo}` });
    }
  }
  for (const k of ['alarmLow', 'warnLow', 'warnHigh', 'alarmHigh'] as const) {
    const x = v(k);
    if (x === undefined) continue;
    if (rangeMin !== undefined && x < rangeMin) issues.push({ path: k, message: 'Must be within the engineering range' });
    else if (rangeMax !== undefined && x > rangeMax) issues.push({ path: k, message: 'Must be within the engineering range' });
  }
  return issues;
}

export const createTagSchema = z
  .object({ deviceId: z.uuid('Select a device'), ...tagConfigShape })
  .superRefine((t, ctx) => {
    for (const issue of validateTagLimits(t)) ctx.addIssue({ code: 'custom', path: [issue.path], message: issue.message });
  });
export type CreateTagInput = z.infer<typeof createTagSchema>;

/**
 * Key, device and data type are immutable: history is keyed by tag and changing the type
 * would reinterpret stored readings. Cross-field limits are re-validated by the service
 * against the merged configuration.
 */
export const updateTagSchema = z
  .object({
    name: tagConfigShape.name,
    description: descriptionSchema.nullable(),
    unit: z.string().trim().max(32).nullable(),
    pollingIntervalMs: tagConfigShape.pollingIntervalMs,
    decimals: z.number().int().min(0).max(9).nullable(),
    rangeMin: finite.nullable(),
    rangeMax: finite.nullable(),
    alarmLow: finite.nullable(),
    warnLow: finite.nullable(),
    warnHigh: finite.nullable(),
    alarmHigh: finite.nullable(),
    /** null clears the mapping (e.g. before switching the device to another protocol family). */
    source: tagSourceTransportSchema.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field');
export type UpdateTagInput = z.infer<typeof updateTagSchema>;

export const TAG_SORT_FIELDS = ['key', 'name', 'createdAt'] as const;
export const listTagsQuerySchema = paginationQuerySchema.extend({
  plantId: z.uuid().optional(),
  gatewayId: z.uuid().optional(),
  deviceId: z.uuid().optional(),
  dataType: z.enum(TAG_DATA_TYPES).optional(),
  isActive: queryBoolean.optional(),
  pageSize: z.coerce.number().int().min(1).max(500).default(50),
  sortBy: z.enum(TAG_SORT_FIELDS).default('key'),
});
export type ListTagsQuery = z.infer<typeof listTagsQuerySchema>;

export interface TagDto {
  id: string;
  key: string;
  name: string;
  description: string | null;
  dataType: TagDataType;
  unit: string | null;
  pollingIntervalMs: number;
  decimals: number | null;
  rangeMin: number | null;
  rangeMax: number | null;
  alarmLow: number | null;
  warnLow: number | null;
  warnHigh: number | null;
  alarmHigh: number | null;
  /** Validated source for the device protocol, defaults applied; null when not mapped. */
  source: TagSource | null;
  isActive: boolean;
  /** A value older than this is shown as stale. */
  staleAfterMs: number;
  device: { id: string; code: string; name: string; protocol: DeviceProtocol };
  gateway: { id: string; code: string };
  plant: { id: string; code: string; name: string };
  createdAt: string;
  updatedAt: string;
}

/** Staleness threshold: three missed polls, never below 15 seconds. */
export function staleAfterMs(pollingIntervalMs: number): number {
  return Math.max(15_000, pollingIntervalMs * 3);
}

export type LimitState = 'NORMAL' | 'WARN_LOW' | 'WARN_HIGH' | 'ALARM_LOW' | 'ALARM_HIGH';

export function evaluateLimits(value: number, t: Omit<TagLimits, 'dataType' | 'unit'>): LimitState {
  if (t.alarmLow != null && value <= t.alarmLow) return 'ALARM_LOW';
  if (t.alarmHigh != null && value >= t.alarmHigh) return 'ALARM_HIGH';
  if (t.warnLow != null && value <= t.warnLow) return 'WARN_LOW';
  if (t.warnHigh != null && value >= t.warnHigh) return 'WARN_HIGH';
  return 'NORMAL';
}
