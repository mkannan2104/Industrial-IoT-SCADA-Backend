import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConnectivityStatus } from '@industrix/contracts';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { DomainEventBus } from '../../common/events/domain-events.js';

interface Transition {
  id: string;
  plant_id: string;
  previous_status: ConnectivityStatus;
  status: ConnectivityStatus;
  last_seen_at: Date | null;
  reason: string;
}

/**
 * Owns connectivity state of devices (every device is its own MQTT client).
 *
 * - Activity (telemetry, heartbeat, "online" status) moves a device to ONLINE and advances last_seen_at.
 * - The offline sweep moves devices to OFFLINE when last_seen_at is older than their timeout.
 * - A device "offline" status (Last Will) moves it to OFFLINE immediately.
 *
 * last_seen_at writes are coalesced to one per second per device to limit write amplification.
 *
 * Every transition is a single conditional UPDATE that reports the previous status, so concurrent writers
 * (MQTT, HTTP, sweep) cannot record a transition twice. Transitions are persisted to connectivity_events
 * and then published as `connectivity.changed`.
 */
@Injectable()
export class DeviceHealthService {
  private readonly logger = new Logger(DeviceHealthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: DomainEventBus,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Records that a device communicated at `at` (server receive time). */
  async recordActivity(deviceId: string, at: Date, reason: string): Promise<void> {
    const transitions = await this.prisma.$queryRaw<Transition[]>`
      UPDATE devices d
         SET last_seen_at = GREATEST(COALESCE(d.last_seen_at, ${at}::timestamptz), ${at}::timestamptz),
             status = 'ONLINE',
             status_changed_at = CASE WHEN prev.status <> 'ONLINE' THEN ${at}::timestamptz ELSE d.status_changed_at END
        FROM (SELECT id, status FROM devices WHERE id = ${deviceId}::uuid AND is_active FOR UPDATE) prev
       WHERE d.id = prev.id
         AND (prev.status <> 'ONLINE' OR d.last_seen_at IS NULL
              OR d.last_seen_at < ${at}::timestamptz - interval '1 second')
   RETURNING d.id, d.plant_id, prev.status AS previous_status, d.status, d.last_seen_at, ${reason}::text AS reason`;
    await this.publish(transitions.filter(changed), at);
  }

  /** The device reported itself offline (Last Will or graceful shutdown): it goes OFFLINE now. */
  async markDeviceOffline(deviceId: string, at: Date, reason: string): Promise<void> {
    const rows = await this.prisma.$queryRaw<Transition[]>`
      UPDATE devices d SET status = 'OFFLINE', status_changed_at = ${at}::timestamptz
        FROM (SELECT id, status FROM devices WHERE id = ${deviceId}::uuid AND status = 'ONLINE' FOR UPDATE) prev
       WHERE d.id = prev.id
   RETURNING d.id, d.plant_id, prev.status AS previous_status, d.status, d.last_seen_at, ${reason}::text AS reason`;
    await this.publish(rows, at);
  }

  /**
   * Moves timed-out devices to OFFLINE. Safe to run concurrently on several instances (SKIP LOCKED).
   * Returns the number of transitions.
   */
  async sweep(now: Date = new Date()): Promise<number> {
    const defaultTimeout = this.config.health.defaultOfflineTimeoutSeconds;
    const devices = await this.prisma.$queryRaw<Transition[]>`
      UPDATE devices d SET status = 'OFFLINE', status_changed_at = ${now}::timestamptz
        FROM (SELECT id, status, is_active,
                     (last_seen_at IS NULL
                      OR last_seen_at < ${now}::timestamptz - make_interval(secs => COALESCE(offline_timeout_seconds, ${defaultTimeout}::int))) AS timed_out
                FROM devices
               WHERE status = 'ONLINE'
               FOR UPDATE SKIP LOCKED) prev
       WHERE d.id = prev.id
         AND (NOT prev.is_active OR prev.timed_out)
   RETURNING d.id, d.plant_id, prev.status AS previous_status, d.status, d.last_seen_at,
             CASE WHEN NOT prev.is_active THEN 'DEACTIVATED' ELSE 'TIMEOUT' END AS reason`;
    await this.publish(devices, now);
    return devices.length;
  }

  private async publish(rows: Transition[], at: Date): Promise<void> {
    if (rows.length === 0) return;
    await this.prisma.connectivityEvent.createMany({
      data: rows.map((r) => ({
        entityType: 'DEVICE' as const,
        plantId: r.plant_id,
        deviceId: r.id,
        fromStatus: r.previous_status,
        toStatus: r.status,
        reason: r.reason,
        occurredAt: at,
      })),
    });
    for (const r of rows) {
      this.logger.log({ id: r.id, from: r.previous_status, to: r.status, reason: r.reason }, 'Connectivity changed');
      this.events.emit('connectivity.changed', {
        plantId: r.plant_id,
        deviceId: r.id,
        from: r.previous_status,
        to: r.status,
        lastSeenAt: r.last_seen_at,
        changedAt: at,
        reason: r.reason,
      });
    }
  }
}

const changed = (r: Transition) => r.previous_status !== r.status;
