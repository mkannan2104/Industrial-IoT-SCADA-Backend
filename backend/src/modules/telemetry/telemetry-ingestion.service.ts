import { Inject, Injectable, Logger } from '@nestjs/common';
import type { HeartbeatPayload, IngestResult, StatusPayload, TelemetryPayload } from '@industrix/contracts';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { DomainEventBus } from '../../common/events/domain-events.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { DeviceHealthService } from '../device-health/device-health.service.js';
import { IngestionRegistryService, type DeviceContext } from './ingestion-registry.service.js';
import { MessageRejectedError } from './ingestion-errors.js';
import { validateReadings } from './reading-validator.js';
import { TelemetryRepository } from './telemetry.repository.js';

export interface DeviceAddress {
  plantCode: string;
  deviceCode: string;
}

export type IngestSource = 'mqtt' | 'http';

/**
 * Transport-independent ingestion pipeline shared by MQTT and HTTP:
 * resolve identity → verify ownership (plant → device → tag) → validate readings →
 * persist idempotently → update connectivity → publish `telemetry.persisted`.
 *
 * Throws MessageRejectedError for permanent problems; any other error is transient (e.g. database
 * unavailable) and the caller should retry the message.
 */
@Injectable()
export class TelemetryIngestionService {
  private readonly logger = new Logger(TelemetryIngestionService.name);

  constructor(
    private readonly registry: IngestionRegistryService,
    private readonly repository: TelemetryRepository,
    private readonly health: DeviceHealthService,
    private readonly events: DomainEventBus,
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async ingestTelemetry(addr: DeviceAddress, payload: TelemetryPayload, source: IngestSource, receivedAt: Date = new Date()): Promise<IngestResult> {
    const device = await this.resolveDevice(addr);

    const { accepted, rejected } = validateReadings(payload.readings, payload.ts, device.tags, {
      now: receivedAt,
      maxAgeSeconds: this.config.telemetry.maxAgeSeconds,
      maxFutureSkewSeconds: this.config.telemetry.maxFutureSkewSeconds,
    });
    const inserted = await this.repository.insertReadings(accepted, receivedAt);
    await this.health.recordActivity(device.id, receivedAt, 'TELEMETRY');

    if (inserted.length > 0) {
      this.events.emit('telemetry.persisted', {
        plantId: device.plantId,
        readings: inserted.map((r) => ({ ...r, deviceId: device.id })),
      });
    }
    const result: IngestResult = { accepted: inserted.length, duplicates: accepted.length - inserted.length, rejected };
    if (rejected.length > 0) {
      this.logger.warn({ source, device: device.code, messageId: payload.messageId, rejected }, 'Telemetry readings rejected');
    }
    return result;
  }

  async ingestHeartbeat(addr: DeviceAddress, payload: HeartbeatPayload, receivedAt: Date = new Date()): Promise<void> {
    const device = await this.resolveDevice(addr);
    await this.health.recordActivity(device.id, receivedAt, 'HEARTBEAT');

    const reported: Record<string, string | number> = {};
    if (payload.firmwareVersion) reported.firmwareVersion = payload.firmwareVersion;
    if (payload.uptimeSeconds !== undefined) reported.uptimeSeconds = payload.uptimeSeconds;
    if (Object.keys(reported).length > 0) {
      await this.prisma.device.update({ where: { id: device.id }, data: { reported } });
    }
  }

  async ingestStatus(addr: DeviceAddress, payload: StatusPayload, retained: boolean, receivedAt: Date = new Date()): Promise<void> {
    const device = await this.resolveDevice(addr);
    if (payload.state === 'offline') {
      await this.health.markDeviceOffline(device.id, receivedAt, 'DEVICE_REPORTED_OFFLINE');
    } else if (!retained) {
      // A retained "online" may be arbitrarily old; only live announcements count as activity.
      await this.health.recordActivity(device.id, receivedAt, 'STATUS_ONLINE');
    }
  }

  /** Resolves the device named by the topic and checks that its plant matches and that device and plant are active. */
  async resolveDevice(addr: DeviceAddress): Promise<DeviceContext> {
    const device = await this.registry.get(addr.deviceCode);
    if (!device) throw new MessageRejectedError('UNKNOWN_DEVICE', `Unknown device ${addr.deviceCode}`);
    if (device.plantCode !== addr.plantCode) {
      throw new MessageRejectedError('PLANT_MISMATCH', `Device ${addr.deviceCode} does not belong to plant ${addr.plantCode}`);
    }
    if (!device.plantActive) throw new MessageRejectedError('INACTIVE_PLANT', `Plant ${addr.plantCode} is inactive`);
    if (!device.isActive) throw new MessageRejectedError('INACTIVE_DEVICE', `Device ${addr.deviceCode} is inactive`);
    return device;
  }
}
