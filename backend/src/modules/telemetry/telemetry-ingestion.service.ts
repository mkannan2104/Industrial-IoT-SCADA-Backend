import { Inject, Injectable, Logger } from '@nestjs/common';
import type { HeartbeatPayload, IngestResult, StatusPayload, TelemetryPayload } from '@industrix/contracts';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { DomainEventBus } from '../../common/events/domain-events.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { DeviceHealthService } from '../device-health/device-health.service.js';
import { IngestionRegistryService, type DeviceContext, type GatewayContext } from './ingestion-registry.service.js';
import { MessageRejectedError } from './ingestion-errors.js';
import { validateReadings } from './reading-validator.js';
import { TelemetryRepository } from './telemetry.repository.js';

export interface GatewayAddress {
  plantCode: string;
  gatewayCode: string;
}

export type IngestSource = 'mqtt' | 'http';

/**
 * Transport-independent ingestion pipeline shared by MQTT and HTTP:
 * resolve identity → verify ownership (plant → gateway → device → tag) → validate readings →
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

  async ingestTelemetry(
    addr: GatewayAddress & { deviceCode: string },
    payload: TelemetryPayload,
    source: IngestSource,
    receivedAt: Date = new Date(),
  ): Promise<IngestResult> {
    const gateway = await this.resolveGateway(addr);
    const device = this.resolveDevice(gateway, addr.deviceCode);

    const { accepted, rejected } = validateReadings(payload.readings, payload.ts, device.tags, {
      now: receivedAt,
      maxAgeSeconds: this.config.telemetry.maxAgeSeconds,
      maxFutureSkewSeconds: this.config.telemetry.maxFutureSkewSeconds,
    });
    const inserted = await this.repository.insertReadings(accepted, receivedAt);
    await this.health.recordActivity(gateway.id, [device.id], receivedAt, 'TELEMETRY');

    if (inserted.length > 0) {
      this.events.emit('telemetry.persisted', {
        plantId: gateway.plantId,
        readings: inserted.map((r) => ({ ...r, deviceId: device.id, gatewayId: gateway.id })),
      });
    }
    const result: IngestResult = { accepted: inserted.length, duplicates: accepted.length - inserted.length, rejected };
    if (rejected.length > 0) {
      this.logger.warn(
        { source, gateway: gateway.code, device: device.code, messageId: payload.messageId, rejected },
        'Telemetry readings rejected',
      );
    }
    return result;
  }

  async ingestHeartbeat(addr: GatewayAddress, payload: HeartbeatPayload, receivedAt: Date = new Date()): Promise<void> {
    const gateway = await this.resolveGateway(addr);
    const connected: string[] = [];
    const disconnected: string[] = [];
    for (const entry of payload.devices ?? []) {
      const device = gateway.devices.get(entry.device);
      if (!device || !device.isActive) continue; // Unknown devices in a heartbeat are ignored, not fatal.
      (entry.connected ? connected : disconnected).push(device.id);
    }
    await this.health.recordActivity(gateway.id, connected, receivedAt, 'HEARTBEAT');
    await this.health.markDevicesOffline(disconnected, receivedAt, 'FIELD_LINK_DOWN');

    const reported: Record<string, string | number> = {};
    if (payload.firmwareVersion) reported.firmwareVersion = payload.firmwareVersion;
    if (payload.uptimeSeconds !== undefined) reported.uptimeSeconds = payload.uptimeSeconds;
    if (Object.keys(reported).length > 0) {
      await this.prisma.gateway.update({ where: { id: gateway.id }, data: { reported: reported as Prisma.InputJsonValue } });
    }
  }

  async ingestStatus(addr: GatewayAddress, payload: StatusPayload, retained: boolean, receivedAt: Date = new Date()): Promise<void> {
    const gateway = await this.resolveGateway(addr);
    if (payload.state === 'offline') {
      await this.health.markGatewayOffline(gateway.id, receivedAt, 'GATEWAY_REPORTED_OFFLINE');
    } else if (!retained) {
      // A retained "online" may be arbitrarily old; only live announcements count as activity.
      await this.health.recordActivity(gateway.id, [], receivedAt, 'STATUS_ONLINE');
    }
  }

  /** Resolves the gateway and checks that the topic's plant matches and both are active. */
  async resolveGateway(addr: GatewayAddress): Promise<GatewayContext> {
    const gateway = await this.registry.get(addr.gatewayCode);
    if (!gateway) throw new MessageRejectedError('UNKNOWN_GATEWAY', `Unknown gateway ${addr.gatewayCode}`);
    if (gateway.plantCode !== addr.plantCode) {
      throw new MessageRejectedError('PLANT_MISMATCH', `Gateway ${addr.gatewayCode} does not belong to plant ${addr.plantCode}`);
    }
    if (!gateway.plantActive) throw new MessageRejectedError('INACTIVE_PLANT', `Plant ${addr.plantCode} is inactive`);
    if (!gateway.isActive) throw new MessageRejectedError('INACTIVE_GATEWAY', `Gateway ${addr.gatewayCode} is inactive`);
    return gateway;
  }

  private resolveDevice(gateway: GatewayContext, deviceCode: string): DeviceContext {
    const device = gateway.devices.get(deviceCode);
    if (!device) throw new MessageRejectedError('UNKNOWN_DEVICE', `Device ${deviceCode} is not registered on gateway ${gateway.code}`);
    if (!device.isActive) throw new MessageRejectedError('INACTIVE_DEVICE', `Device ${deviceCode} is inactive`);
    return device;
  }
}
