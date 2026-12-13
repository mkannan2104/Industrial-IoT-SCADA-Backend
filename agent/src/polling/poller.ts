import { sleep, type Clock } from '../clock.js';
import { AgentError, errorMessage } from '../errors.js';
import type { Logger } from '../logger.js';
import { FailureTracker } from './failures.js';
import type { PollTagBase, Reading, ReadingSink, TagReader, TagReadResult } from './types.js';

export interface PollerOptions<T extends PollTagBase> {
  tags: readonly T[];
  reader: TagReader<T>;
  sink: ReadingSink;
  clock: Clock;
  logger: Logger;
  failureLogIntervalMs?: number;
  /** Called after every cycle with what it read; used to track the equipment link state. */
  onCycle?: (outcome: CycleOutcome) => void;
}

/** Result of one polling cycle: how many tags were read and, if any failed, the first failure. */
export interface CycleOutcome {
  ok: number;
  failed: number;
  firstError: AgentError | undefined;
}

/**
 * Polls tags grouped by polling interval. One loop per distinct interval; the reader serialises access to the
 * shared connection. A failed read publishes nothing for that tag in that cycle.
 */
export class DevicePoller<T extends PollTagBase> {
  private readonly groups = new Map<number, T[]>();
  private readonly failures: FailureTracker;
  private readonly inflight = new Set<Promise<void>>();
  private readonly loops: Promise<void>[] = [];
  private abort: AbortController | undefined;
  private paused = false;

  constructor(private readonly options: PollerOptions<T>) {
    for (const tag of options.tags) {
      const group = this.groups.get(tag.pollingIntervalMs);
      if (group) group.push(tag);
      else this.groups.set(tag.pollingIntervalMs, [tag]);
    }
    this.failures = new FailureTracker(options.clock, options.logger, options.failureLogIntervalMs);
  }

  get failureCount(): number {
    return this.failures.failureCount;
  }

  get tagCount(): number {
    return this.options.tags.length;
  }

  get intervals(): number[] {
    return [...this.groups.keys()].sort((a, b) => a - b);
  }

  start(): void {
    if (this.abort) return;
    const abort = new AbortController();
    this.abort = abort;
    for (const interval of this.groups.keys()) {
      this.loops.push(
        this.loop(interval, abort.signal).catch((error: unknown) => {
          this.options.logger.error({ intervalMs: interval, err: errorMessage(error) }, 'polling loop crashed');
        }),
      );
    }
  }

  /** Stops the loops, waits for reads in flight and closes the reader. */
  async stop(): Promise<void> {
    this.abort?.abort();
    this.abort = undefined;
    await Promise.all(this.loops.splice(0));
    await Promise.all(this.inflight);
    await this.options.reader.close();
  }

  /** Suspends polling and releases the equipment connection (used while a connection test owns the line). */
  async pause(): Promise<void> {
    this.paused = true;
    await Promise.all(this.inflight);
    await this.options.reader.release();
  }

  resume(): void {
    this.paused = false;
  }

  /** One polling cycle for the tags of an interval group. Never throws. */
  runCycle(intervalMs: number): Promise<void> {
    const tags = this.groups.get(intervalMs) ?? [];
    const cycle = this.cycle(tags);
    this.inflight.add(cycle);
    return cycle.finally(() => this.inflight.delete(cycle));
  }

  private reportCycle(outcome: CycleOutcome): void {
    try {
      this.options.onCycle?.(outcome);
    } catch (error) {
      this.options.logger.error({ err: errorMessage(error) }, 'cycle observer failed');
    }
  }

  private async loop(intervalMs: number, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      if (this.paused) {
        await sleep(50, signal);
        continue;
      }
      const startedAt = this.options.clock.now();
      await this.runCycle(intervalMs);
      await sleep(Math.max(0, intervalMs - (this.options.clock.now() - startedAt)), signal);
    }
  }

  private async cycle(tags: readonly T[]): Promise<void> {
    let results: TagReadResult[];
    try {
      results = await this.options.reader.readTags(tags);
    } catch (error) {
      const failure = new AgentError('UNEXPECTED', errorMessage(error), { cause: error });
      results = tags.map((t) => ({ key: t.key, ok: false, error: failure }));
    }
    const at = this.options.clock.now();
    const readings: Reading[] = [];
    let firstError: AgentError | undefined;
    for (const r of results) {
      if (r.ok) {
        this.failures.success(r.key);
        readings.push({ tag: r.key, value: r.value, at });
      } else {
        firstError ??= r.error;
        this.failures.failure(r.key, r.error);
      }
    }
    this.reportCycle({ ok: readings.length, failed: results.length - readings.length, firstError });
    if (readings.length === 0) return;
    try {
      await this.options.sink.publish(readings);
    } catch (error) {
      this.options.logger.error({ err: errorMessage(error), readings: readings.length }, 'publishing telemetry failed');
    }
  }
}
