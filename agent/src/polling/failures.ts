import type { Clock } from '../clock.js';
import { errorCode, errorMessage } from '../errors.js';
import type { Logger } from '../logger.js';

interface TagFailure {
  consecutive: number;
  lastLoggedAt: number;
  lastCode: string;
}

/**
 * Counts read failures for the device and logs them without flooding: the first failure of a tag, a change of
 * the failure code, and then at most one warning per interval; recovery is logged once.
 */
export class FailureTracker {
  private total = 0;
  private readonly byTag = new Map<string, TagFailure>();

  constructor(
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly logIntervalMs = 60_000,
  ) {}

  get failureCount(): number {
    return this.total;
  }

  failure(tag: string, error: unknown): void {
    this.total += 1;
    const now = this.clock.now();
    const code = errorCode(error);
    const state = this.byTag.get(tag);
    if (!state) {
      this.byTag.set(tag, { consecutive: 1, lastLoggedAt: now, lastCode: code });
      this.logger.warn({ tag, code, reason: errorMessage(error), failures: this.total }, 'read failed, no value published for this tag');
      return;
    }
    state.consecutive += 1;
    if (code !== state.lastCode || now - state.lastLoggedAt >= this.logIntervalMs) {
      state.lastLoggedAt = now;
      state.lastCode = code;
      this.logger.warn({ tag, code, reason: errorMessage(error), consecutive: state.consecutive, failures: this.total }, 'read still failing');
    }
  }

  success(tag: string): void {
    const state = this.byTag.get(tag);
    if (!state) return;
    this.byTag.delete(tag);
    this.logger.info({ tag, afterFailures: state.consecutive }, 'read recovered');
  }
}
