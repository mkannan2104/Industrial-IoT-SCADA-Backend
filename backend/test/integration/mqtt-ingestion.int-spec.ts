import type { MqttClient } from 'mqtt';
import { topics } from '@industrix/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IngestionStatsService } from '../../src/modules/telemetry/ingestion-stats.service.js';
import { MqttIngestionService } from '../../src/modules/mqtt/mqtt-ingestion.service.js';
import { ADMIN, createUser, login, resetData, startApp, waitFor, type TestApp } from '../support/app.js';
import { createTopology, type Topology } from '../support/fixtures.js';
import { connectDevice, publish, telemetry } from '../support/mqtt.js';

describe('MQTT ingestion through Mosquitto', () => {
  let t: TestApp;
  let topo: Topology;
  let dev: MqttClient;
  let token: string;
  const clients: MqttClient[] = [];

  const stats = () => t.app.get(IngestionStatsService).snapshot();
  const telemetryTopic = () => topics.telemetry(topo.plant.code, topo.device.code);
  const count = (tagId: string) => t.prisma.telemetryReading.count({ where: { tagId } });

  beforeAll(async () => {
    t = await startApp();
    await waitFor(async () => t.app.get(MqttIngestionService).connected);
    await resetData(t.prisma);
    await createUser(t, { ...ADMIN, role: 'ADMIN' });
    token = (await login(t, ADMIN.email, ADMIN.password)).token;
    topo = await createTopology(t, token, { plant: 'MQTT-P', device: 'EM-1' });
    dev = await connectDevice(topo.device.credentials.username, topo.device.credentials.password);
    clients.push(dev);
  });
  afterEach(() => undefined);
  afterAll(async () => {
    for (const c of clients) await c.endAsync(true);
    await t.close();
  });

  it('persists valid telemetry and marks the device online', async () => {
    const ts = new Date(Date.now() - 500);
    await publish(dev, telemetryTopic(), telemetry([{ tag: 'voltage', value: 231.2 }, { tag: 'current', value: 12.5 }], ts));
    await waitFor(async () => (await count(topo.tags.current!.id)) === 1);
    const reading = await t.prisma.telemetryReading.findFirstOrThrow({ where: { tagId: topo.tags.voltage!.id } });
    expect(reading).toMatchObject({ value: 231.2, quality: 'GOOD' });
    expect(reading.time.toISOString()).toBe(ts.toISOString());
    const device = await t.prisma.device.findUniqueOrThrow({ where: { id: topo.device.id } });
    expect(device.status).toBe('ONLINE');
  });

  it('stores a redelivered (duplicate) message only once', async () => {
    const msg = telemetry([{ tag: 'power', value: 4.2 }], new Date(Date.now() - 300));
    await publish(dev, telemetryTopic(), msg);
    await publish(dev, telemetryTopic(), msg);
    await waitFor(async () => stats().readings.duplicates >= 1);
    expect(await count(topo.tags.power!.id)).toBe(1);
  });

  it('rejects malformed messages and keeps processing later ones', async () => {
    const before = stats().messages.rejected;
    await publish(dev, telemetryTopic(), '{"not": "valid json"');
    await publish(dev, telemetryTopic(), { ts: 'not-a-date', readings: [] });
    await publish(dev, telemetryTopic(), telemetry([{ tag: 'temperature', value: 41.5 }]));
    await waitFor(async () => (await count(topo.tags.temperature!.id)) === 1);
    const s = stats();
    expect(s.messages.rejected - before).toBe(2);
    expect(s.rejectionsByReason).toMatchObject({ INVALID_JSON: 1, SCHEMA_VIOLATION: 1 });
  });

  it('rejects unknown tags, stale timestamps and out-of-range values per reading', async () => {
    const before = stats().readings.rejected;
    await publish(dev, telemetryTopic(), {
      ts: new Date().toISOString(),
      readings: [
        { tag: 'no_such_tag', value: 1 },
        { tag: 'voltage', value: 9999 },
        { tag: 'voltage', value: 230, ts: new Date(Date.now() - 30 * 86_400_000).toISOString() },
        { tag: 'current', value: 10, ts: new Date(Date.now() + 3_600_000).toISOString() },
      ],
    });
    await waitFor(async () => stats().readings.rejected - before === 4);
    expect(stats().rejectionsByReason).toMatchObject({ UNKNOWN_TAG: 1, OUT_OF_RANGE: 1, TIMESTAMP_TOO_OLD: 1, TIMESTAMP_IN_FUTURE: 1 });
  });

  it('broker refuses wrong credentials and drops publishes outside the device namespace', async () => {
    await expect(connectDevice(topo.device.credentials.username, 'wrong-password')).rejects.toThrow(/Connection refused/);
    const before = stats().messages.received;
    // Same device, but claiming another plant: the broker ACL drops it before it reaches the backend.
    await publish(dev, topics.telemetry('OTHER-PLANT', topo.device.code), telemetry([{ tag: 'voltage', value: 1 }]));
    await publish(dev, telemetryTopic(), telemetry([{ tag: 'voltage', value: 232 }], new Date(Date.now() - 100)));
    await waitFor(async () => stats().messages.received > before);
    expect(stats().messages.received - before).toBe(1);
  });

  it('keeps one device out of another device\'s topics, in both directions', async () => {
    const other = await t
      .http()
      .post('/api/v1/devices')
      .set('Authorization', `Bearer ${token}`)
      .send({ plantId: topo.plant.id, code: 'SENS-9', name: 'Neighbour', type: 'SENSOR', protocol: 'MQTT' })
      .expect(201);
    await t
      .http()
      .post('/api/v1/tags')
      .set('Authorization', `Bearer ${token}`)
      .send({ deviceId: other.body.data.device.id, key: 'level', name: 'Level', dataType: 'FLOAT', pollingIntervalMs: 1000 })
      .expect(201);

    // EM-1 tries to publish as SENS-9: dropped by the broker, nothing reaches the backend.
    const before = stats().messages.received;
    await publish(dev, topics.telemetry(topo.plant.code, 'SENS-9'), telemetry([{ tag: 'level', value: 1 }]));
    await publish(dev, telemetryTopic(), telemetry([{ tag: 'voltage', value: 233 }], new Date(Date.now() - 50)));
    await waitFor(async () => stats().messages.received > before);
    expect(stats().messages.received - before).toBe(1);
    const level = await t.prisma.tag.findFirstOrThrow({ where: { deviceId: other.body.data.device.id, key: 'level' } });
    expect(await count(level.id)).toBe(0);

    // EM-1 may subscribe to its own downlink topics only.
    const own = await dev.subscribeAsync(topics.config(topo.plant.code, topo.device.code), { qos: 1 });
    expect(own[0]?.qos).toBe(1);
    // (SUBACK 0x80; mqtt.js turns the refusal into an error.)
    await expect(dev.subscribeAsync(topics.config(topo.plant.code, 'SENS-9'), { qos: 1 })).rejects.toThrow(/Subscribe error/);
    await expect(dev.subscribeAsync(telemetryTopic(), { qos: 1 })).rejects.toThrow(/Subscribe error/);
  });

  it('applies heartbeats (reported values) and the Last Will takes the device offline', async () => {
    await publish(dev, topics.heartbeat(topo.plant.code, topo.device.code), { ts: new Date().toISOString(), firmwareVersion: '2.4.1', uptimeSeconds: 120 });
    const row = await waitFor(async () => {
      const d = await t.prisma.device.findUniqueOrThrow({ where: { id: topo.device.id } });
      return d.reported && typeof d.reported === 'object' && 'firmwareVersion' in d.reported ? d : null;
    });
    expect(row.reported).toMatchObject({ firmwareVersion: '2.4.1', uptimeSeconds: 120 });
    const shown = await t.http().get(`/api/v1/devices/${topo.device.id}`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(shown.body.data.metadata).toMatchObject({ 'reported.firmwareVersion': '2.4.1' });

    const withWill = await connectDevice(topo.device.credentials.username, topo.device.credentials.password, { will: { plantCode: topo.plant.code } });
    // Abrupt disconnect: the broker publishes the Last Will.
    withWill.stream.destroy();
    await waitFor(async () => (await t.prisma.device.findUniqueOrThrow({ where: { id: topo.device.id } })).status === 'OFFLINE', 15_000);
  });

  it('stops accepting a deactivated device at the broker and in ingestion', async () => {
    await t.http().post(`/api/v1/devices/${topo.device.id}/deactivate`).set('Authorization', `Bearer ${token}`).expect(200);
    await expect(connectDevice(topo.device.credentials.username, topo.device.credentials.password)).rejects.toThrow(/Connection refused/);
    await t.http().post(`/api/v1/devices/${topo.device.id}/activate`).set('Authorization', `Bearer ${token}`).expect(200);
    const again = await connectDevice(topo.device.credentials.username, topo.device.credentials.password);
    clients.push(again);
  });

  it('disconnects the live session and refuses the old secret after credential rotation', async () => {
    const live = await connectDevice(topo.device.credentials.username, topo.device.credentials.password);
    clients.push(live);
    const closed = new Promise<void>((resolve) => live.once('close', () => resolve()));
    const res = await t.http().post(`/api/v1/devices/${topo.device.id}/rotate-credentials`).set('Authorization', `Bearer ${token}`).expect(200);
    await closed;
    await expect(connectDevice(topo.device.credentials.username, topo.device.credentials.password)).rejects.toThrow(/Connection refused/);
    const rotated = await connectDevice(res.body.data.credentials.username, res.body.data.credentials.password);
    clients.push(rotated);
    expect(rotated.connected).toBe(true);
  });
});
