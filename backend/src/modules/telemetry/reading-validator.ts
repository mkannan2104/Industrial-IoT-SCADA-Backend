import type { DataQuality, ReadingPayload, RejectionReason, TagDataType } from '@industrix/contracts';

export interface TagRule {
  id: string;
  key: string;
  dataType: TagDataType;
  rangeMin: number | null;
  rangeMax: number | null;
  isActive: boolean;
}

export interface ValidatedReading {
  tagId: string;
  time: Date;
  value: number;
  quality: DataQuality;
}

export interface ValidationOutcome {
  accepted: ValidatedReading[];
  rejected: { tag: string; reason: RejectionReason }[];
}

export interface TimeWindow {
  now: Date;
  maxAgeSeconds: number;
  maxFutureSkewSeconds: number;
}

/** Converts a payload value to the stored numeric representation, or null if it does not match the tag type. */
export function coerceValue(dataType: TagDataType, value: number | boolean): number | null {
  if (dataType === 'BOOLEAN') {
    if (typeof value === 'boolean') return value ? 1 : 0;
    return value === 0 || value === 1 ? value : null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (dataType === 'INTEGER' && !Number.isSafeInteger(value)) return null;
  return value;
}

/**
 * Validates the readings of one telemetry message against the device's tag configuration.
 * Pure function: no I/O, deterministic for a given `window.now`.
 */
export function validateReadings(
  readings: ReadingPayload[],
  messageTs: string,
  tags: ReadonlyMap<string, TagRule>,
  window: TimeWindow,
): ValidationOutcome {
  const accepted: ValidatedReading[] = [];
  const rejected: ValidationOutcome['rejected'] = [];
  const seen = new Set<string>();
  const oldest = window.now.getTime() - window.maxAgeSeconds * 1000;
  const newest = window.now.getTime() + window.maxFutureSkewSeconds * 1000;

  for (const r of readings) {
    const tag = tags.get(r.tag);
    if (!tag) {
      rejected.push({ tag: r.tag, reason: 'UNKNOWN_TAG' });
      continue;
    }
    if (!tag.isActive) {
      rejected.push({ tag: r.tag, reason: 'INACTIVE_TAG' });
      continue;
    }
    const value = coerceValue(tag.dataType, r.value);
    if (value === null) {
      rejected.push({ tag: r.tag, reason: 'TYPE_MISMATCH' });
      continue;
    }
    if ((tag.rangeMin !== null && value < tag.rangeMin) || (tag.rangeMax !== null && value > tag.rangeMax)) {
      rejected.push({ tag: r.tag, reason: 'OUT_OF_RANGE' });
      continue;
    }
    // Timestamps carry an explicit offset (validated by the schema); Date normalises them to UTC.
    const time = new Date(r.ts ?? messageTs);
    if (time.getTime() < oldest) {
      rejected.push({ tag: r.tag, reason: 'TIMESTAMP_TOO_OLD' });
      continue;
    }
    if (time.getTime() > newest) {
      rejected.push({ tag: r.tag, reason: 'TIMESTAMP_IN_FUTURE' });
      continue;
    }
    const key = `${tag.id}@${time.getTime()}`;
    if (seen.has(key)) {
      rejected.push({ tag: r.tag, reason: 'DUPLICATE_IN_MESSAGE' });
      continue;
    }
    seen.add(key);
    accepted.push({ tagId: tag.id, time, value, quality: r.quality });
  }
  return { accepted, rejected };
}
