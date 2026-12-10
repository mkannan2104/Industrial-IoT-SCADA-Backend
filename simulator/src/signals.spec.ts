import { describe, expect, it } from 'vitest';
import { createRng, EnergyMeterModel, readingsFor } from './signals.js';

describe('createRng', () => {
  it('is deterministic per seed and stays in [0, 1)', () => {
    const a = createRng(42);
    const b = createRng(42);
    const values = Array.from({ length: 1000 }, () => a());
    expect(values.slice(0, 5)).toEqual(Array.from({ length: 5 }, () => b()));
    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
  });
});

describe('EnergyMeterModel', () => {
  const start = Date.parse('2026-12-10T08:00:00Z');
  const run = (opts: ConstructorParameters<typeof EnergyMeterModel>[0], n: number) => {
    const model = new EnergyMeterModel(opts);
    return Array.from({ length: n }, (_, i) => model.sample(new Date(start + i * 1000)));
  };

  it('produces plausible, internally consistent values', () => {
    for (const s of run({ seed: 7 }, 600)) {
      expect(s.voltage).toBeGreaterThan(220);
      expect(s.voltage).toBeLessThan(240);
      expect(s.current).toBeGreaterThanOrEqual(0);
      expect(s.current).toBeLessThan(80);
      // P = V·I·PF, within rounding.
      expect(Math.abs(s.power - (s.voltage * s.current * 0.92) / 1000)).toBeLessThan(0.01);
      expect(s.temperature).toBeGreaterThan(20);
      expect(s.temperature).toBeLessThan(60);
    }
  });

  it('is reproducible for a seed', () => {
    expect(run({ seed: 3 }, 20)).toEqual(run({ seed: 3 }, 20));
  });

  it('drives voltage above the warning limit in overvoltage mode', () => {
    const samples = run({ seed: 1, overvoltage: true }, 120);
    expect(samples.at(-1)!.voltage).toBeGreaterThan(250);
  });
});

describe('readingsFor', () => {
  it('maps configured tag keys and skips keys the model does not produce', () => {
    const sample = { voltage: 230.1, current: 40, power: 8.47, temperature: 35 };
    expect(readingsFor(['voltage', 'power', 'humidity'], sample)).toEqual([
      { tag: 'voltage', value: 230.1, quality: 'GOOD' },
      { tag: 'power', value: 8.47, quality: 'GOOD' },
    ]);
  });
});
