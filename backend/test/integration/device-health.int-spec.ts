import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainEventBus, type DomainEvents } from '../../src/common/events/domain-events.js';
import { DeviceHealthService } from '../../src/modules/device-health/device-health.service.js';
import { ADMIN, createUser, login, resetData, startApp, type TestApp } from '../support/app.js';
import { createTopology, type Topology } from '../support/fixtures.js';

describe('device health (connectivity state machine)', () => {
  let t: TestApp;
  let topo: Topology;
  let health: DeviceHealthService;
  let events: DomainEvents['connectivity.changed'][];

  beforeAll(async () => {
    t = await startApp({ MQTT_INGESTION_ENABLED: 'false' });
    health = t.app.get(DeviceHealthService);
    t.app.get(DomainEventBus).on('connectivity.changed', (e) => void events.push(e));
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    events = [];
    await resetData(t.prisma);
    await createUser(t, { ...ADMIN, role: 'ADMIN' });
    const { token } = await login(t, ADMIN.email, ADMIN.password);
    topo = await createTopology(t, token, { plant: 'HEALTH', device: 'EM-1' });
  });

  const deviceStatus = async () => (await t.prisma.device.findUniqueOrThrow({ where: { id: topo.device.id } })).status;

  it('goes UNKNOWN → ONLINE on activity, records and emits the transition once', async () => {
    const at = new Date();
    await health.recordActivity(topo.device.id, at, 'TELEMETRY');
    await health.recordActivity(topo.device.id, new Date(at.getTime() + 2000), 'TELEMETRY');
    expect(await deviceStatus()).toBe('ONLINE');
    expect(events.map((e) => `${e.from}->${e.to}`)).toEqual(['UNKNOWN->ONLINE']);
    expect(await t.prisma.connectivityEvent.count({ where: { entityType: 'DEVICE', deviceId: topo.device.id } })).toBe(1);
  });

  it('goes OFFLINE only after the configured timeout and back ONLINE on reconnect', async () => {
    const at = new Date();
    await health.recordActivity(topo.device.id, at, 'TELEMETRY');
    events = [];

    await health.sweep(new Date(at.getTime() + 9_000)); // timeout is 10 s
    expect(await deviceStatus()).toBe('ONLINE');

    await health.sweep(new Date(at.getTime() + 11_000));
    expect(await deviceStatus()).toBe('OFFLINE');
    expect(events.map((e) => e.reason)).toEqual(['TIMEOUT']);

    events = [];
    await health.recordActivity(topo.device.id, new Date(at.getTime() + 20_000), 'HEARTBEAT');
    expect(await deviceStatus()).toBe('ONLINE');
    expect(events.map((e) => `${e.from}->${e.to}`)).toEqual(['OFFLINE->ONLINE']);
  });

  it('takes the device offline immediately when it reports itself offline (Last Will)', async () => {
    const at = new Date();
    await health.recordActivity(topo.device.id, at, 'TELEMETRY');
    await health.markDeviceOffline(topo.device.id, new Date(at.getTime() + 1000), 'DEVICE_REPORTED_OFFLINE');
    expect(await deviceStatus()).toBe('OFFLINE');
    expect(events.at(-1)).toMatchObject({ deviceId: topo.device.id, reason: 'DEVICE_REPORTED_OFFLINE' });
    // Already offline: nothing more is recorded.
    const count = await t.prisma.connectivityEvent.count();
    await health.markDeviceOffline(topo.device.id, new Date(at.getTime() + 2000), 'DEVICE_REPORTED_OFFLINE');
    expect(await t.prisma.connectivityEvent.count()).toBe(count);
  });

  it('records a single transition under concurrent activity', async () => {
    const at = new Date();
    await Promise.all(Array.from({ length: 8 }, (_, i) => health.recordActivity(topo.device.id, new Date(at.getTime() + i), 'TELEMETRY')));
    expect(events).toHaveLength(1);
    expect(await t.prisma.connectivityEvent.count({ where: { entityType: 'DEVICE' } })).toBe(1);
  });

  it('ignores activity of deactivated devices and takes them offline in the sweep', async () => {
    const at = new Date();
    await health.recordActivity(topo.device.id, at, 'TELEMETRY');
    await t.prisma.device.update({ where: { id: topo.device.id }, data: { isActive: false } });
    await health.sweep(new Date(at.getTime() + 1000));
    expect(await deviceStatus()).toBe('OFFLINE');
    expect(events.at(-1)?.reason).toBe('DEACTIVATED');
    await health.recordActivity(topo.device.id, new Date(at.getTime() + 2000), 'TELEMETRY');
    expect(await deviceStatus()).toBe('OFFLINE');
  });
});
