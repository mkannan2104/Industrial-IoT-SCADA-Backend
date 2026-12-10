import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConnectivityStatus } from '@industrix/contracts';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { DomainEventBus } from '../../common/events/domain-events.js';

interface Transition {
  id: string;
  plant_id: string;
  gateway_id: string;
  previous_status: ConnectivityStatus;
  status: ConnectivityStatus;
  last_seen_at: Date | null;
  reason: string;
}


/**
 * Owns connectivity state of gateways and devices.
 *
 * - Activity (telemetry, heartbeat, "online" status) moves an entity to ONLINE and advances last_seen_at.
 * - The offline sweep moves entities to OFFLINE when last_seen_at is older than their timeout.
 * - A gateway "offline" status (Last Will) or a heartbeat reporting a broken field link moves entities to
 *   OFFLINE immediately.
 *
 * last_seen_at writes are coalesced to one per second per entity to limit write amplification.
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

  /** Records that a gateway (and optionally some of its devices) communicated at `at` (server receive time). */
  async recordActivity(gatewayId: string, deviceIds: string[], at: Date, reason: string): Promise<void> {
    const gatewayTransitions = await this.prisma.$queryRaw<Transition[]>`
      UPDATE gateways g
         SET last_seen_at = GREATEST(COALESCE(g.last_seen_at, ${at}::timestamptz), ${at}::timestamptz),
             status = 'ONLINE',
             status_changed_at = CASE WHEN prev.status <> 'ONLINE' THEN ${at}::timestamptz ELSE g.status_changed_at END
        FROM (SELECT id, status FROM gateways WHERE id = ${gatewayId}::uuid AND is_active FOR UPDATE) prev
       WHERE g.id = prev.id
         AND (prev.status <> 'ONLINE' OR g.last_seen_at IS NULL
              OR g.last_seen_at < ${at}::timestamptz - interval '1 second')
   RETURNING g.id, g.plant_id, g.id AS gateway_id, prev.status AS previous_status, g.status, g.last_seen_at, ${reason}::text AS reason`;

    let deviceTransitions: Transition[] = [];
    if (deviceIds.length > 0) {
      deviceTransitions = await this.prisma.$queryRaw<Transition[]>`
        UPDATE devices d
           SET last_seen_at = GREATEST(COALESCE(d.last_seen_at, ${at}::timestamptz), ${at}::timestamptz),
               status = 'ONLINE',
               status_changed_at = CASE WHEN prev.status <> 'ONLINE' THEN ${at}::timestamptz ELSE d.status_changed_at END
          FROM (SELECT id, status FROM devices WHERE id = ANY(${deviceIds}::uuid[]) AND is_active ORDER BY id FOR UPDATE) prev
         WHERE d.id = prev.id
           AND (prev.status <> 'ONLINE' OR d.last_seen_at IS NULL
                OR d.last_seen_at < ${at}::timestamptz - interval '1 second')
     RETURNING d.id, d.plant_id, d.gateway_id, prev.status AS previous_status, d.status, d.last_seen_at, ${reason}::text AS reason`;
    }
    await this.publish('GATEWAY', gatewayTransitions.filter(changed), at);
    await this.publish('DEVICE', deviceTransitions.filter(changed), at);
  }

  /** Gateway reported itself offline (Last Will or graceful shutdown): it and its devices go OFFLINE now. */
  async markGatewayOffline(gatewayId: string, at: Date, reason: string): Promise<void> {
    const gw = await this.prisma.$queryRaw<Transition[]>`
      UPDATE gateways g SET status = 'OFFLINE', status_changed_at = ${at}::timestamptz
        FROM (SELECT id, status FROM gateways WHERE id = ${gatewayId}::uuid AND status = 'ONLINE' FOR UPDATE) prev
       WHERE g.id = prev.id
   RETURNING g.id, g.plant_id, g.id AS gateway_id, prev.status AS previous_status, g.status, g.last_seen_at, ${reason}::text AS reason`;
    const devices = await this.prisma.$queryRaw<Transition[]>`
      UPDATE devices d SET status = 'OFFLINE', status_changed_at = ${at}::timestamptz
        FROM (SELECT id, status FROM devices WHERE gateway_id = ${gatewayId}::uuid AND status = 'ONLINE' ORDER BY id FOR UPDATE) prev
       WHERE d.id = prev.id
   RETURNING d.id, d.plant_id, d.gateway_id, prev.status AS previous_status, d.status, d.last_seen_at, 'GATEWAY_OFFLINE'::text AS reason`;
    await this.publish('GATEWAY', gw, at);
    await this.publish('DEVICE', devices, at);
  }

  /** The gateway reports it lost the field-bus link to these devices. */
  async markDevicesOffline(deviceIds: string[], at: Date, reason: string): Promise<void> {
    if (deviceIds.length === 0) return;
    const rows = await this.prisma.$queryRaw<Transition[]>`
      UPDATE devices d SET status = 'OFFLINE', status_changed_at = ${at}::timestamptz
        FROM (SELECT id, status FROM devices WHERE id = ANY(${deviceIds}::uuid[]) AND status <> 'OFFLINE' ORDER BY id FOR UPDATE) prev
       WHERE d.id = prev.id
   RETURNING d.id, d.plant_id, d.gateway_id, prev.status AS previous_status, d.status, d.last_seen_at, ${reason}::text AS reason`;
    await this.publish('DEVICE', rows, at);
  }

  /**
   * Moves timed-out entities to OFFLINE. Safe to run concurrently on several instances (SKIP LOCKED).
   * Returns the number of transitions.
   */
  async sweep(now: Date = new Date()): Promise<number> {
    const defaultTimeout = this.config.health.defaultOfflineTimeoutSeconds;
    const gateways = await this.prisma.$queryRaw<Transition[]>`
      UPDATE gateways g SET status = 'OFFLINE', status_changed_at = ${now}::timestamptz
        FROM (SELECT id, status, is_active FROM gateways
               WHERE status = 'ONLINE'
                 AND (NOT is_active OR last_seen_at IS NULL
                      OR last_seen_at < ${now}::timestamptz - make_interval(secs => COALESCE(offline_timeout_seconds, ${defaultTimeout}::int)))
               FOR UPDATE SKIP LOCKED) prev
       WHERE g.id = prev.id
   RETURNING g.id, g.plant_id, g.id AS gateway_id, prev.status AS previous_status, g.status, g.last_seen_at,
             CASE WHEN prev.is_active THEN 'TIMEOUT' ELSE 'DEACTIVATED' END AS reason`;
    const devices = await this.prisma.$queryRaw<Transition[]>`
      UPDATE devices d SET status = 'OFFLINE', status_changed_at = ${now}::timestamptz
        FROM (SELECT d2.id, d2.status, d2.is_active, gw.status AS gateway_status,
                     (d2.last_seen_at IS NULL
                      OR d2.last_seen_at < ${now}::timestamptz - make_interval(secs => COALESCE(d2.offline_timeout_seconds, ${defaultTimeout}::int))) AS timed_out
                FROM devices d2
                JOIN gateways gw ON gw.id = d2.gateway_id
               WHERE d2.status = 'ONLINE'
               FOR UPDATE OF d2 SKIP LOCKED) prev
       WHERE d.id = prev.id
         AND (NOT prev.is_active OR prev.timed_out OR prev.gateway_status = 'OFFLINE')
   RETURNING d.id, d.plant_id, d.gateway_id, prev.status AS previous_status, d.status, d.last_seen_at,
             CASE WHEN NOT prev.is_active THEN 'DEACTIVATED' WHEN prev.timed_out THEN 'TIMEOUT' ELSE 'GATEWAY_OFFLINE' END AS reason`;
    await this.publish('GATEWAY', gateways, now);
    await this.publish('DEVICE', devices, now);
    return gateways.length + devices.length;
  }

  private async publish(entityType: 'GATEWAY' | 'DEVICE', rows: Transition[], at: Date): Promise<void> {
    if (rows.length === 0) return;
    await this.prisma.connectivityEvent.createMany({
      data: rows.map((r) => ({
        entityType,
        plantId: r.plant_id,
        gatewayId: r.gateway_id,
        deviceId: entityType === 'DEVICE' ? r.id : null,
        fromStatus: r.previous_status,
        toStatus: r.status,
        reason: r.reason,
        occurredAt: at,
      })),
    });
    for (const r of rows) {
      this.logger.log({ entityType, id: r.id, from: r.previous_status, to: r.status, reason: r.reason }, 'Connectivity changed');
      this.events.emit('connectivity.changed', {
        entityType,
        plantId: r.plant_id,
        gatewayId: r.gateway_id,
        deviceId: entityType === 'DEVICE' ? r.id : null,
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
