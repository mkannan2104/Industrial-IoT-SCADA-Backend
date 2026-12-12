import { describe, expect, it, vi } from 'vitest';
import { DomainEventBus } from '../../common/events/domain-events.js';
import { unitConfig } from '../../../test/support/unit-config.js';
import { stub } from '../../../test/support/doubles.js';
import type { DomainEvents } from '../../common/events/domain-events.js';
import { DeviceHealthService } from '../device-health/device-health.service.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { IngestionRegistryService, type DeviceContext } from './ingestion-registry.service.js';
import { MessageRejectedError } from './ingestion-errors.js';
import { TelemetryRepository } from './telemetry.repository.js';
import { TelemetryIngestionService } from './telemetry-ingestion.service.js';

const device = (over: Partial<DeviceContext> = {}): DeviceContext => ({
  id: 'dev-id',
  code: 'EM-1',
  plantId: 'plant-id',
  plantCode: 'PA',
  plantActive: true,
  isActive: true,
  secretHash: 'x',
  tags: new Map([['voltage', { id: 'tag-v', key: 'voltage', dataType: 'FLOAT' as const, rangeMin: null, rangeMax: null, isActive: true }]]),
  ...over,
});

function setup(ctx: DeviceContext | null, inserted: number) {
  const registry = stub(IngestionRegistryService, { get: vi.fn<IngestionRegistryService['get']>().mockResolvedValue(ctx) });
  const insertReadings = vi.fn<TelemetryRepository['insertReadings']>((rows) => Promise.resolve(rows.slice(0, inserted)));
  const repository = stub(TelemetryRepository, { insertReadings });
  const health = {
    recordActivity: vi.fn<DeviceHealthService['recordActivity']>().mockResolvedValue(undefined),
    markDeviceOffline: vi.fn<DeviceHealthService['markDeviceOffline']>().mockResolvedValue(undefined),
  };
  const events = new DomainEventBus();
  const persisted = vi.fn<(e: DomainEvents['telemetry.persisted']) => void>();
  events.on('telemetry.persisted', persisted);
  const svc = new TelemetryIngestionService(registry, repository, stub(DeviceHealthService, health), events, stub(PrismaService), unitConfig());
  return { svc, insertReadings, health, persisted };
}

const now = new Date();
const payload = { ts: now.toISOString(), readings: [{ tag: 'voltage', value: 231, quality: 'GOOD' as const }] };
const addr = { plantCode: 'PA', deviceCode: 'EM-1' };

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
    const { svc, health, persisted } = setup(device(), 1);
    const result = await svc.ingestTelemetry(addr, payload, 'mqtt', now);
    expect(result).toEqual({ accepted: 1, duplicates: 0, rejected: [] });
    expect(health.recordActivity).toHaveBeenCalledWith('dev-id', now, 'TELEMETRY');
    expect(persisted).toHaveBeenCalledWith({
      plantId: 'plant-id',
      readings: [expect.objectContaining({ tagId: 'tag-v', deviceId: 'dev-id', value: 231 })],
    });
  });

  it('counts redelivered readings as duplicates and publishes nothing', async () => {
    const { svc, persisted, health } = setup(device(), 0);
    const result = await svc.ingestTelemetry(addr, payload, 'mqtt', now);
    expect(result).toEqual({ accepted: 0, duplicates: 1, rejected: [] });
    expect(persisted).not.toHaveBeenCalled();
    expect(health.recordActivity).toHaveBeenCalled();
  });

  it('verifies plant → device ownership before accepting data', async () => {
    expect(await code(setup(null, 1).svc.ingestTelemetry(addr, payload, 'mqtt'))).toBe('UNKNOWN_DEVICE');
    expect(await code(setup(device(), 1).svc.ingestTelemetry({ ...addr, plantCode: 'PB' }, payload, 'mqtt'))).toBe('PLANT_MISMATCH');
    expect(await code(setup(device({ isActive: false }), 1).svc.ingestTelemetry(addr, payload, 'mqtt'))).toBe('INACTIVE_DEVICE');
    expect(await code(setup(device({ plantActive: false }), 1).svc.ingestTelemetry(addr, payload, 'mqtt'))).toBe('INACTIVE_PLANT');
  });

  it('ignores telemetry for a device the platform does not know and persists nothing', async () => {
    const { svc, insertReadings, health, persisted } = setup(null, 1);
    expect(await code(svc.ingestTelemetry({ ...addr, deviceCode: 'OTHER-1' }, payload, 'mqtt'))).toBe('UNKNOWN_DEVICE');
    expect(insertReadings).not.toHaveBeenCalled();
    expect(health.recordActivity).not.toHaveBeenCalled();
    expect(persisted).not.toHaveBeenCalled();
  });

  it('marks the device offline on an "offline" status and ignores retained "online"', async () => {
    const { svc, health } = setup(device(), 0);
    await svc.ingestStatus(addr, { state: 'offline' }, true, now);
    expect(health.markDeviceOffline).toHaveBeenCalledWith('dev-id', now, 'DEVICE_REPORTED_OFFLINE');
    await svc.ingestStatus(addr, { state: 'online' }, true, now);
    expect(health.recordActivity).not.toHaveBeenCalled();
    await svc.ingestStatus(addr, { state: 'online' }, false, now);
    expect(health.recordActivity).toHaveBeenCalledWith('dev-id', now, 'STATUS_ONLINE');
  });
});
