import { describe, expect, it, vi } from 'vitest';
import { DomainEventBus } from '../../common/events/domain-events.js';
import { unitConfig } from '../../../test/support/unit-config.js';
import { stub } from '../../../test/support/doubles.js';
import type { DomainEvents } from '../../common/events/domain-events.js';
import { DeviceHealthService } from '../device-health/device-health.service.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { IngestionRegistryService, type GatewayContext } from './ingestion-registry.service.js';
import { MessageRejectedError } from './ingestion-errors.js';
import { TelemetryRepository } from './telemetry.repository.js';
import { TelemetryIngestionService } from './telemetry-ingestion.service.js';

const gateway = (over: Partial<GatewayContext> = {}): GatewayContext => ({
  id: 'gw-id',
  code: 'GW-1',
  plantId: 'plant-id',
  plantCode: 'PA',
  plantActive: true,
  isActive: true,
  secretHash: 'x',
  devices: new Map([
    [
      'EM-1',
      {
        id: 'dev-id',
        code: 'EM-1',
        isActive: true,
        tags: new Map([['voltage', { id: 'tag-v', key: 'voltage', dataType: 'FLOAT' as const, rangeMin: null, rangeMax: null, isActive: true }]]),
      },
    ],
    ['OLD-1', { id: 'old-id', code: 'OLD-1', isActive: false, tags: new Map() }],
  ]),
  ...over,
});

function setup(ctx: GatewayContext | null, inserted: number) {
  const registry = stub(IngestionRegistryService, { get: vi.fn<IngestionRegistryService['get']>().mockResolvedValue(ctx) });
  const repository = stub(TelemetryRepository, {
    insertReadings: vi.fn<TelemetryRepository['insertReadings']>((rows) => Promise.resolve(rows.slice(0, inserted))),
  });
  const health = {
    recordActivity: vi.fn<DeviceHealthService['recordActivity']>().mockResolvedValue(undefined),
    markDevicesOffline: vi.fn<DeviceHealthService['markDevicesOffline']>().mockResolvedValue(undefined),
    markGatewayOffline: vi.fn<DeviceHealthService['markGatewayOffline']>().mockResolvedValue(undefined),
  };
  const events = new DomainEventBus();
  const persisted = vi.fn<(e: DomainEvents['telemetry.persisted']) => void>();
  events.on('telemetry.persisted', persisted);
  const svc = new TelemetryIngestionService(registry, repository, stub(DeviceHealthService, health), events, stub(PrismaService), unitConfig());
  return { svc, repository, health, persisted };
}

const now = new Date();
const payload = { ts: now.toISOString(), readings: [{ tag: 'voltage', value: 231, quality: 'GOOD' as const }] };
const addr = { plantCode: 'PA', gatewayCode: 'GW-1', deviceCode: 'EM-1' };

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof MessageRejectedError ? err.code : 'OTHER';
  }
};

describe('TelemetryIngestionService', () => {
  it('persists, records activity and publishes only newly inserted readings', async () => {
    const { svc, health, persisted } = setup(gateway(), 1);
    const result = await svc.ingestTelemetry(addr, payload, 'mqtt', now);
    expect(result).toEqual({ accepted: 1, duplicates: 0, rejected: [] });
    expect(health.recordActivity).toHaveBeenCalledWith('gw-id', ['dev-id'], now, 'TELEMETRY');
    expect(persisted).toHaveBeenCalledWith({
      plantId: 'plant-id',
      readings: [expect.objectContaining({ tagId: 'tag-v', deviceId: 'dev-id', gatewayId: 'gw-id', value: 231 })],
    });
  });

  it('counts redelivered readings as duplicates and publishes nothing', async () => {
    const { svc, persisted, health } = setup(gateway(), 0);
    const result = await svc.ingestTelemetry(addr, payload, 'mqtt', now);
    expect(result).toEqual({ accepted: 0, duplicates: 1, rejected: [] });
    expect(persisted).not.toHaveBeenCalled();
    expect(health.recordActivity).toHaveBeenCalled();
  });

  it('verifies plant → gateway → device ownership before accepting data', async () => {
    expect(await code(setup(null, 1).svc.ingestTelemetry(addr, payload, 'mqtt'))).toBe('UNKNOWN_GATEWAY');
    expect(await code(setup(gateway(), 1).svc.ingestTelemetry({ ...addr, plantCode: 'PB' }, payload, 'mqtt'))).toBe('PLANT_MISMATCH');
    expect(await code(setup(gateway({ isActive: false }), 1).svc.ingestTelemetry(addr, payload, 'mqtt'))).toBe('INACTIVE_GATEWAY');
    expect(await code(setup(gateway({ plantActive: false }), 1).svc.ingestTelemetry(addr, payload, 'mqtt'))).toBe('INACTIVE_PLANT');
    expect(await code(setup(gateway(), 1).svc.ingestTelemetry({ ...addr, deviceCode: 'NOPE' }, payload, 'mqtt'))).toBe('UNKNOWN_DEVICE');
    expect(await code(setup(gateway(), 1).svc.ingestTelemetry({ ...addr, deviceCode: 'OLD-1' }, payload, 'mqtt'))).toBe('INACTIVE_DEVICE');
  });

  it('marks the gateway offline on an "offline" status and ignores retained "online"', async () => {
    const { svc, health } = setup(gateway(), 0);
    await svc.ingestStatus({ plantCode: 'PA', gatewayCode: 'GW-1' }, { state: 'offline' }, true, now);
    expect(health.markGatewayOffline).toHaveBeenCalledWith('gw-id', now, 'GATEWAY_REPORTED_OFFLINE');
    await svc.ingestStatus({ plantCode: 'PA', gatewayCode: 'GW-1' }, { state: 'online' }, true, now);
    expect(health.recordActivity).not.toHaveBeenCalled();
    await svc.ingestStatus({ plantCode: 'PA', gatewayCode: 'GW-1' }, { state: 'online' }, false, now);
    expect(health.recordActivity).toHaveBeenCalledWith('gw-id', [], now, 'STATUS_ONLINE');
  });
});
