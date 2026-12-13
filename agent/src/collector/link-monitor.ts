import { collectorDeviceStatusSchema, type CollectorDeviceStatus } from '@industrix/contracts';
import type { Clock } from '../clock.js';
import type { Logger } from '../logger.js';
import type { CycleOutcome } from '../polling/poller.js';

export interface LinkMonitorOptions {
  /** Device the link belongs to, for logs. */
  device: string;
  publish: (status: CollectorDeviceStatus) => void;
  clock: Clock;
  logger: Logger;
  /** Consecutive cycles without a single successful read before the link is reported down. */
  threshold?: number;
}

/**
 * Equipment link state of one device as seen by the collector. After `threshold` consecutive cycles in which no tag
 * could be read the link is reported `offline` with the error code of the last such cycle (once); the first successful
 * read after that reports `online` (once). Nothing is reported before the first outage.
 */
export class LinkMonitor {
  private failedCycles = 0;
  private down = false;

  constructor(private readonly options: LinkMonitorOptions) {}

  get isDown(): boolean {
    return this.down;
  }

  observe(outcome: CycleOutcome): void {
    if (outcome.ok > 0) {
      this.failedCycles = 0;
      if (this.down) {
        this.down = false;
        this.options.logger.info({ device: this.options.device }, 'equipment link up again');
        this.emit({ state: 'online', ts: this.ts() });
      }
      return;
    }
    if (outcome.failed === 0) return;
    this.failedCycles += 1;
    if (this.down || this.failedCycles < (this.options.threshold ?? 3)) return;
    this.down = true;
    const code = outcome.firstError?.code ?? 'UNEXPECTED';
    const reason = /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : 'UNEXPECTED';
    this.options.logger.warn({ device: this.options.device, reason, cycles: this.failedCycles }, 'equipment link down');
    this.emit({ state: 'offline', ts: this.ts(), reason });
  }

  private ts(): string {
    return new Date(this.options.clock.now()).toISOString();
  }

  private emit(status: CollectorDeviceStatus): void {
    this.options.publish(collectorDeviceStatusSchema.parse(status));
  }
}
