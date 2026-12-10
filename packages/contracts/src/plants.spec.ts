import { describe, expect, it } from 'vitest';
import { createPlantSchema } from './plants.js';

describe('plant contracts', () => {
  const base = { code: 'PLANT-A', name: 'Plant A' };

  it('accepts IANA time zones and defaults to UTC', () => {
    expect(createPlantSchema.parse(base).timezone).toBe('UTC');
    expect(createPlantSchema.parse({ ...base, timezone: 'Asia/Kolkata' }).timezone).toBe('Asia/Kolkata');
  });

  it('rejects unknown time zones', () => {
    expect(createPlantSchema.safeParse({ ...base, timezone: 'Mars/Olympus' }).success).toBe(false);
  });
});
