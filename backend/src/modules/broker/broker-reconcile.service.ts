import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { BrokerProvisioningService } from './broker-provisioning.service.js';
import { deviceRoleName } from './dynsec.js';

const FIRST_RUN_MS = 500;
const RETRY_MS = 10_000;
const AFTER_RECONNECT_MS = 2_000;

/**
 * Keeps the broker's identities consistent with the database, at start-up and after the broker reconnects:
 *  - the platform collector's service account exists with exactly its role and the configured password;
 *  - devices read by the platform (collection PLATFORM) have no broker client or role left (e.g. devices created
 *    before collection modes existed, or a switch whose broker clean-up failed).
 * Retries until it succeeds; it never logs credentials.
 */
@Injectable()
export class BrokerReconcileService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BrokerReconcileService.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly broker: BrokerProvisioningService,
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.unsubscribe = this.broker.onReconnect(() => this.schedule(AFTER_RECONNECT_MS));
    this.schedule(FIRST_RUN_MS);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    this.unsubscribe?.();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    // reconcile() failures are handled in schedule(); this promise does not reject.
    await this.running;
  }

  private schedule(delayMs: number): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.running = this.reconcile()
        .catch((err: unknown) => {
          this.logger.warn({ err: err instanceof Error ? err.message : 'unknown error' }, `Broker reconciliation failed; retrying in ${RETRY_MS / 1000} s`);
          this.schedule(RETRY_MS);
        })
        .finally(() => {
          this.running = null;
        });
    }, delayMs);
    this.timer.unref();
  }

  /** One reconciliation pass. Public for tests. */
  async reconcile(): Promise<void> {
    await this.broker.ensureCollector();
    this.logger.log({ username: this.config.collector.username }, 'Platform collector broker account is provisioned');

    const reserved = new Set([this.config.mqtt.username, this.config.collector.username]);
    const platformDevices = await this.prisma.device.findMany({ where: { collection: 'PLATFORM' }, select: { code: true } });
    if (platformDevices.length === 0) return;
    const { clients, roles } = await this.broker.listIdentities();
    for (const { code } of platformDevices) {
      if (reserved.has(code)) continue;
      if (!clients.has(code) && !roles.has(deviceRoleName(code))) continue;
      await this.broker.removeDevice(code);
      this.logger.log({ device: code }, 'Removed the broker identity of a device read by the platform collector');
    }
  }
}
