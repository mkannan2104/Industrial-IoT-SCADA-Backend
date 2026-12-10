/**
 * Synthetic three-phase energy-meter signals for demos and load tests.
 * Deterministic for a given seed so tests can assert on the output. Not a physical model.
 */

/** Mulberry32: small, fast, seedable PRNG. */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export interface MeterSample {
  voltage: number;
  current: number;
  power: number;
  temperature: number;
}

export interface MeterOptions {
  seed?: number;
  nominalVoltage?: number;
  /** Mean load current in amperes. */
  baseCurrent?: number;
  powerFactor?: number;
  ambientC?: number;
  /** When set, the voltage drifts upwards to exercise warning/alarm limits. */
  overvoltage?: boolean;
}

const round = (v: number, decimals: number) => Math.round(v * 10 ** decimals) / 10 ** decimals;

/**
 * Energy meter: voltage around nominal with small noise; a daily-ish load profile on current;
 * active power from V·I·PF; enclosure temperature following load with thermal lag.
 */
export class EnergyMeterModel {
  private readonly rng: () => number;
  private readonly o: Required<MeterOptions>;
  private temperature: number;
  private overvoltageOffset = 0;

  constructor(options: MeterOptions = {}) {
    this.o = {
      seed: options.seed ?? Date.now(),
      nominalVoltage: options.nominalVoltage ?? 230,
      baseCurrent: options.baseCurrent ?? 40,
      powerFactor: options.powerFactor ?? 0.92,
      ambientC: options.ambientC ?? 28,
      overvoltage: options.overvoltage ?? false,
    };
    this.rng = createRng(this.o.seed);
    this.temperature = this.o.ambientC + 5;
  }

  /** Gaussian-ish noise in [-1, 1] (sum of uniforms). */
  private noise(): number {
    return (this.rng() + this.rng() + this.rng() - 1.5) / 1.5;
  }

  sample(at: Date): MeterSample {
    // Load cycles over ~10 minutes so changes are visible in a short demo.
    const phase = (at.getTime() / 600_000) * 2 * Math.PI;
    const load = 1 + 0.35 * Math.sin(phase) + 0.08 * this.noise();
    if (this.o.overvoltage) this.overvoltageOffset = Math.min(this.overvoltageOffset + 0.5, 30);

    const voltage = this.o.nominalVoltage + 2.5 * this.noise() + this.overvoltageOffset;
    const current = Math.max(0, this.o.baseCurrent * load);
    const power = (voltage * current * this.o.powerFactor) / 1000;
    const target = this.o.ambientC + 0.25 * current;
    this.temperature += (target - this.temperature) * 0.05 + 0.1 * this.noise();

    return { voltage: round(voltage, 2), current: round(current, 2), power: round(power, 3), temperature: round(this.temperature, 2) };
  }
}

/** Maps model output onto the tag keys configured for a device; keys the model does not produce are skipped. */
export function readingsFor(tags: string[], sample: MeterSample): { tag: string; value: number; quality: 'GOOD' }[] {
  const values = new Map<string, number>(Object.entries(sample));
  return tags.flatMap((tag) => {
    const value = values.get(tag);
    return value === undefined ? [] : [{ tag, value, quality: 'GOOD' as const }];
  });
}
