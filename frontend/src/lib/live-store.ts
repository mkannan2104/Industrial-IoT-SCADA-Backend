import type { LiveReading, TelemetryUpdateEvent } from '@industrix/contracts';

export interface LivePoint {
  t: number;
  v: number;
  q: LiveReading['quality'];
}

const MAX_POINTS_PER_TAG = 3_600;

/**
 * Client-side buffer of realtime readings. Keeps the newest reading per tag and a bounded series per tag.
 * Batches are ordered by the server's sequence number; stale or repeated batches are ignored.
 */
export class LiveTelemetryStore {
  private lastSeq = 0;
  private readonly latest = new Map<string, LiveReading>();
  private readonly series = new Map<string, LivePoint[]>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  /** Call on every (re)connect: a restarted server starts its sequence again. */
  resetSequence(): void {
    this.lastSeq = 0;
  }

  /** Returns false when the batch was dropped as out of order or duplicate. */
  apply(event: TelemetryUpdateEvent): boolean {
    if (event.seq <= this.lastSeq) return false;
    this.lastSeq = event.seq;
    let changed = false;
    for (const r of event.readings) {
      const current = this.latest.get(r.tagId);
      if (current && current.ts >= r.ts) continue;
      this.latest.set(r.tagId, r);
      const points = this.series.get(r.tagId) ?? [];
      points.push({ t: new Date(r.ts).getTime(), v: r.value, q: r.quality });
      if (points.length > MAX_POINTS_PER_TAG) points.splice(0, points.length - MAX_POINTS_PER_TAG);
      this.series.set(r.tagId, points);
      changed = true;
    }
    if (changed) this.notify();
    return true;
  }

  getLatest(tagId: string): LiveReading | undefined {
    return this.latest.get(tagId);
  }

  getSeries(tagId: string): readonly LivePoint[] {
    return this.series.get(tagId) ?? [];
  }

  getVersion = (): number => this.version;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private notify(): void {
    this.version++;
    for (const l of this.listeners) l();
  }
}

export const liveTelemetry = new LiveTelemetryStore();
