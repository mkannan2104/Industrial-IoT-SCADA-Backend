import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { DeviceHealthService } from './device-health.service.js';

/** Periodically applies offline timeouts. Runs are never overlapped. */
@Injectable()
export class OfflineSweeperService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OfflineSweeperService.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private readonly health: DeviceHealthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.runOnce(), this.config.health.sweepIntervalMs);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  /** Executes one sweep unless one is already in progress. Errors are logged; the next tick retries. */
  runOnce(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.health
      .sweep()
      .then(() => undefined)
      .catch((err: unknown) => this.logger.error({ err }, 'Offline sweep failed'))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }
}
