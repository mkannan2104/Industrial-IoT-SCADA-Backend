import { deviceConfigNoticeSchema } from '@industrix/contracts';
import { errorMessage } from '../errors.js';
import type { Logger } from '../logger.js';
import { ConfigAuthError } from './client.js';

/** Anything versioned by content hash: one device's configuration or the collector's. */
export interface VersionedConfig {
  version: string;
}

export interface ConfigControllerOptions<T extends VersionedConfig> {
  /** Downloads the current configuration (single attempt). */
  download: () => Promise<T>;
  /** Replaces the running configuration. Called one at a time, never concurrently. */
  apply: (config: T) => Promise<void>;
  /** Credentials were rejected while refreshing. */
  onAuthFailure: (error: ConfigAuthError) => void;
  logger: Logger;
  debounceMs?: number;
  recheckMs?: number;
}

/**
 * Keeps the running configuration current: reacts to config notices (debounced), re-checks periodically, and applies a
 * new configuration only after it was downloaded completely. A failed download keeps the running configuration.
 */
export class ConfigController<T extends VersionedConfig> {
  private running: T | undefined;
  private debounceTimer: NodeJS.Timeout | undefined;
  private recheckTimer: NodeJS.Timeout | undefined;
  private queue: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(private readonly options: ConfigControllerOptions<T>) {}

  get version(): string | undefined {
    return this.running?.version;
  }

  /** Applies the first configuration (already downloaded) and starts the periodic re-check. */
  async start(initial: T): Promise<void> {
    await this.applyConfig(initial);
    const every = this.options.recheckMs ?? 5 * 60_000;
    this.recheckTimer = setInterval(() => this.requestRefresh(0), every);
  }

  stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.debounceTimer);
    clearInterval(this.recheckTimer);
    return this.queue;
  }

  /** Raw payload of the retained config topic. */
  handleNotice(payload: Buffer): void {
    let json: unknown;
    try {
      json = JSON.parse(payload.toString('utf8'));
    } catch (error) {
      this.options.logger.warn({ err: errorMessage(error) }, 'config notice is not valid JSON, ignored');
      return;
    }
    const notice = deviceConfigNoticeSchema.safeParse(json);
    if (!notice.success) {
      this.options.logger.warn({ issues: notice.error.issues.map((i) => i.message) }, 'config notice does not match the schema, ignored');
      return;
    }
    if (notice.data.version === this.running?.version) {
      this.options.logger.debug({ version: notice.data.version }, 'config notice matches the running configuration');
      return;
    }
    this.options.logger.info({ version: notice.data.version }, 'new configuration announced');
    this.requestRefresh(this.options.debounceMs ?? 750);
  }

  /** Downloads and applies if the version changed. Resolves when finished. */
  refresh(): Promise<void> {
    const run = this.queue.then(() => this.refreshNow());
    this.queue = run;
    return run;
  }

  private requestRefresh(delayMs: number): void {
    if (this.stopped) return;
    clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.refresh().catch((error: unknown) => {
        this.options.logger.error({ err: errorMessage(error) }, 'configuration refresh failed');
      });
    }, delayMs);
  }

  private async refreshNow(): Promise<void> {
    if (this.stopped) return;
    let next: T;
    try {
      next = await this.options.download();
    } catch (error) {
      if (error instanceof ConfigAuthError) {
        this.options.onAuthFailure(error);
        return;
      }
      this.options.logger.warn({ err: errorMessage(error) }, 'configuration refresh failed, keeping the running configuration');
      // Retry soon rather than waiting for the next periodic check.
      this.requestRefresh(30_000);
      return;
    }
    if (next.version === this.running?.version) return;
    await this.applyConfig(next);
  }

  private async applyConfig(config: T): Promise<void> {
    try {
      await this.options.apply(config);
      this.running = config;
      this.options.logger.info({ version: config.version }, 'configuration applied');
    } catch (error) {
      this.options.logger.error({ err: errorMessage(error) }, 'applying the configuration failed');
    }
  }
}
