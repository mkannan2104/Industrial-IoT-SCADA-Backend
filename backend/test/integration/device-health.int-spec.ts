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
    topo = await createTopology(t, token, { plant: 'HEALTH', gateway: 'GW-HEALTH', device: 'EM-1' });
  });

  const gatewayStatus = async () => (await t.prisma.gateway.findUniqueOrThrow({ where: { id: topo.gateway.gateway.id } })).status;
  const deviceStatus = async () => (await t.prisma.device.findUniqueOrThrow({ where: { id: topo.device.id } })).status;

  it('goes UNKNOWN → ONLINE on activity, records and emits the transition once', async () => {
    const at = new Date();
    await health.recordActivity(topo.gateway.gateway.id, [topo.device.id], at, 'TELEMETRY');
    await health.recordActivity(topo.gateway.gateway.id, [topo.device.id], new Date(at.getTime() + 2000), 'TELEMETRY');
    expect(await gatewayStatus()).toBe('ONLINE');
    expect(await deviceStatus()).toBe('ONLINE');
    expect(events.map((e) => `${e.entityType}:${e.from}->${e.to}`)).toEqual(['GATEWAY:UNKNOWN->ONLINE', 'DEVICE:UNKNOWN->ONLINE']);
    expect(await t.prisma.connectivityEvent.count()).toBe(2);
  });

  it('goes OFFLINE only after the configured timeout and back ONLINE on reconnect', async () => {
    const at = new Date();
    await health.recordActivity(topo.gateway.gateway.id, [topo.device.id], at, 'TELEMETRY');
    events = [];

    await health.sweep(new Date(at.getTime() + 9_000)); // timeout is 10 s
    expect(await gatewayStatus()).toBe('ONLINE');

    await health.sweep(new Date(at.getTime() + 11_000));
    expect(await gatewayStatus()).toBe('OFFLINE');
    expect(await deviceStatus()).toBe('OFFLINE');
    expect(events.map((e) => `${e.entityType}:${e.reason}`)).toEqual(['GATEWAY:TIMEOUT', 'DEVICE:TIMEOUT']);

    events = [];
    await health.recordActivity(topo.gateway.gateway.id, [topo.device.id], new Date(at.getTime() + 20_000), 'HEARTBEAT');
    expect(await gatewayStatus()).toBe('ONLINE');
    expect(events.map((e) => `${e.entityType}:${e.from}->${e.to}`)).toEqual(['GATEWAY:OFFLINE->ONLINE', 'DEVICE:OFFLINE->ONLINE']);
  });

  it('takes devices offline with their gateway (Last Will) and on field-link loss', async () => {
    const at = new Date();
    await health.recordActivity(topo.gateway.gateway.id, [topo.device.id], at, 'TELEMETRY');
    await health.markDevicesOffline([topo.device.id], new Date(at.getTime() + 1000), 'FIELD_LINK_DOWN');
    expect(await deviceStatus()).toBe('OFFLINE');
    expect(await gatewayStatus()).toBe('ONLINE');

    await health.recordActivity(topo.gateway.gateway.id, [topo.device.id], new Date(at.getTime() + 2000), 'TELEMETRY');
    await health.markGatewayOffline(topo.gateway.gateway.id, new Date(at.getTime() + 3000), 'GATEWAY_REPORTED_OFFLINE');
    expect(await gatewayStatus()).toBe('OFFLINE');
    expect(await deviceStatus()).toBe('OFFLINE');
    expect(events.at(-1)).toMatchObject({ entityType: 'DEVICE', reason: 'GATEWAY_OFFLINE' });
  });

  it('records a single transition under concurrent activity', async () => {
    const at = new Date();
    await Promise.all(
      Array.from({ length: 8 }, (_, i) => health.recordActivity(topo.gateway.gateway.id, [topo.device.id], new Date(at.getTime() + i), 'TELEMETRY')),
    );
    expect(events.filter((e) => e.entityType === 'GATEWAY')).toHaveLength(1);
    expect(await t.prisma.connectivityEvent.count({ where: { entityType: 'GATEWAY' } })).toBe(1);
  });

  it('ignores activity of deactivated gateways and takes them offline in the sweep', async () => {
    const at = new Date();
    await health.recordActivity(topo.gateway.gateway.id, [], at, 'TELEMETRY');
    await t.prisma.gateway.update({ where: { id: topo.gateway.gateway.id }, data: { isActive: false } });
    await health.sweep(new Date(at.getTime() + 1000));
    expect(await gatewayStatus()).toBe('OFFLINE');
    expect(events.at(-1)?.reason).toBe('DEACTIVATED');
    await health.recordActivity(topo.gateway.gateway.id, [], new Date(at.getTime() + 2000), 'TELEMETRY');
    expect(await gatewayStatus()).toBe('OFFLINE');
  });
});
