import type { MqttClient } from 'mqtt';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ClientEvents, ServerEvents, topics, type HistoryResponse, type LatestReadingDto } from '@industrix/contracts';
import { DeviceHealthService } from '../../src/modules/device-health/device-health.service.js';
import { ADMIN, createUser, login, resetData, startApp, waitFor, type TestApp } from '../support/app.js';
import { createTopology, type Topology } from '../support/fixtures.js';
import { connectGateway, publish, telemetry } from '../support/mqtt.js';
import { connectSocket, nextEvent, type ClientSocket } from '../support/socket.js';

const OPERATOR = { email: 'operator@test.local', password: 'Operator-Password-2026' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/**
 * The MVP acceptance scenario, end to end against real PostgreSQL/TimescaleDB and Mosquitto:
 * provisioning through the API → gateway publishes over MQTT with its issued credentials →
 * readings persisted → live socket updates → latest/history queries → offline detection → recovery → audit trail.
 */
describe('acceptance scenario (e2e)', () => {
  let t: TestApp;
  let admin: string;
  let operator: string;
  let operatorId: string;
  let a: Topology;
  let b: Topology;
  let gw: MqttClient | undefined;
  let socket: ClientSocket | undefined;
  const t0 = new Date();

  beforeAll(async () => {
    t = await startApp();
    await resetData(t.prisma);
    await createUser(t, { ...ADMIN, role: 'ADMIN' });
  });
  afterAll(async () => {
    socket?.close();
    await gw?.endAsync(true);
    await t.close();
  });

  it('1. admin signs in', async () => {
    admin = (await login(t, ADMIN.email, ADMIN.password)).token;
    const me = await t.http().get('/api/v1/auth/me').set(bearer(admin)).expect(200);
    expect(me.body.data).toMatchObject({ email: ADMIN.email, role: 'ADMIN' });
  });

  it('2-5. admin creates plants, a gateway (credentials shown once), an energy meter and four tags', async () => {
    a = await createTopology(t, admin, { plant: 'PLANT-A', gateway: 'GW-001', device: 'EM-001' });
    b = await createTopology(t, admin, { plant: 'PLANT-B', gateway: 'GW-B01', device: 'EM-B01' });
    expect(a.gateway.credentials).toMatchObject({ username: 'GW-001', topicPrefix: 'industrix/v1/PLANT-A/GW-001/' });
    expect(Object.keys(a.tags).sort()).toEqual(['current', 'power', 'temperature', 'voltage']);
  });

  it('6. admin creates an operator and assigns Plant A', async () => {
    operatorId = await createUser(t, { ...OPERATOR, role: 'OPERATOR' });
    await t.http().put(`/api/v1/plants/${a.plant.id}/users`).set(bearer(admin)).send({ userIds: [operatorId] }).expect(200);
  });

  it('7. operator signs in and sees only Plant A', async () => {
    operator = (await login(t, OPERATOR.email, OPERATOR.password)).token;
    const plants = await t.http().get('/api/v1/plants').set(bearer(operator)).expect(200);
    expect(plants.body.data.map((p: { code: string }) => p.code)).toEqual(['PLANT-A']);
  });

  it('8. operator opens the live dashboard (socket joins Plant A, not Plant B)', async () => {
    socket = await connectSocket(t.baseUrl, operator);
    expect(await socket.timeout(5_000).emitWithAck(ClientEvents.PlantSubscribe, { plantId: b.plant.id })).toEqual({ ok: false, error: 'FORBIDDEN' });
    expect(await socket.timeout(5_000).emitWithAck(ClientEvents.PlantSubscribe, { plantId: a.plant.id })).toEqual({ ok: true, plantId: a.plant.id });
  });

  it('9. gateway connects with its issued credentials and publishes telemetry; the device goes ONLINE', async () => {
    gw = await connectGateway(a.gateway.credentials.username, a.gateway.credentials.password, { will: { plantCode: 'PLANT-A' } });
    const online = nextEvent(socket!, ServerEvents.DeviceStatus, (e) => e.deviceId === a.device.id && e.status === 'ONLINE');
    const live = nextEvent(socket!, ServerEvents.TelemetryUpdate, (e) => e.readings.some((r) => r.tagId === a.tags.voltage!.id));
    await publish(
      gw,
      topics.telemetry('PLANT-A', 'GW-001', 'EM-001'),
      telemetry([
        { tag: 'voltage', value: 231.2 },
        { tag: 'current', value: 42.5 },
        { tag: 'power', value: 9.8 },
        { tag: 'temperature', value: 38.1 },
      ]),
    );
    expect(await online).toMatchObject({ plantId: a.plant.id, previousStatus: 'UNKNOWN', status: 'ONLINE' });

    // 10. the live update arrives over the socket after persistence
    const update = await live;
    expect(update.plantId).toBe(a.plant.id);
    expect(update.readings.find((r) => r.tagId === a.tags.voltage!.id)).toMatchObject({ value: 231.2, quality: 'GOOD' });
  });

  it('11. latest values are served from the database', async () => {
    const res = await t.http().get(`/api/v1/telemetry/latest?plantId=${a.plant.id}`).set(bearer(operator)).expect(200);
    const rows: LatestReadingDto[] = res.body.data;
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    expect(byKey).toEqual({ voltage: 231.2, current: 42.5, power: 9.8, temperature: 38.1 });
  });

  it('12. history returns the stored samples', async () => {
    for (let i = 1; i <= 3; i++) {
      await publish(gw!, topics.telemetry('PLANT-A', 'GW-001', 'EM-001'), telemetry([{ tag: 'voltage', value: 230 + i }], new Date(Date.now() + i)));
    }
    await waitFor(async () => (await t.prisma.telemetryReading.count({ where: { tagId: a.tags.voltage!.id } })) === 4);
    const from = new Date(t0.getTime() - 60_000).toISOString();
    const to = new Date(Date.now() + 60_000).toISOString();
    const res = await t
      .http()
      .get(`/api/v1/telemetry/history?tagIds=${a.tags.voltage!.id}&from=${from}&to=${to}`)
      .set(bearer(operator))
      .expect(200);
    const history: HistoryResponse = res.body.data;
    expect(history.mode).toBe('raw');
    expect(history.series[0]!.points.map((p) => p.v)).toEqual([231.2, 231, 232, 233]);
  });

  it('13. silence beyond the timeout marks gateway and device OFFLINE; new data brings them back', async () => {
    const health = t.app.get(DeviceHealthService);
    const offline = nextEvent(socket!, ServerEvents.DeviceStatus, (e) => e.deviceId === a.device.id && e.status === 'OFFLINE');
    const gwOffline = nextEvent(socket!, ServerEvents.GatewayStatus, (e) => e.gatewayId === a.gateway.gateway.id && e.status === 'OFFLINE');
    await health.sweep(new Date(Date.now() + 11_000));
    expect(await offline).toMatchObject({ reason: 'TIMEOUT', previousStatus: 'ONLINE' });
    await gwOffline;
    const devices = await t.http().get(`/api/v1/devices/${a.device.id}`).set(bearer(operator)).expect(200);
    expect(devices.body.data.status).toBe('OFFLINE');

    const back = nextEvent(socket!, ServerEvents.DeviceStatus, (e) => e.deviceId === a.device.id && e.status === 'ONLINE');
    await publish(gw!, topics.telemetry('PLANT-A', 'GW-001', 'EM-001'), telemetry([{ tag: 'voltage', value: 229.9 }]));
    expect(await back).toMatchObject({ previousStatus: 'OFFLINE' });
    const events = await t.http().get(`/api/v1/connectivity-events?deviceId=${a.device.id}`).set(bearer(operator)).expect(200);
    expect(events.body.data.length).toBeGreaterThanOrEqual(3);
  });

  it('14. the audit trail records configuration and sign-in actions without secrets', async () => {
    const res = await t.http().get('/api/v1/audit-logs?pageSize=100').set(bearer(admin)).expect(200);
    const actions = new Set(res.body.data.map((e: { action: string }) => e.action));
    for (const action of ['AUTH_LOGIN_SUCCEEDED', 'PLANT_CREATED', 'GATEWAY_CREATED', 'DEVICE_CREATED', 'TAG_CREATED', 'PLANT_USERS_ASSIGNED']) {
      expect(actions, action).toContain(action);
    }
    expect(JSON.stringify(res.body)).not.toContain(a.gateway.credentials.password);
  });
});
