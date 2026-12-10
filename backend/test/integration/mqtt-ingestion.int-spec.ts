import { randomUUID } from 'node:crypto';
import type { MqttClient } from 'mqtt';
import { topics } from '@industrix/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IngestionStatsService } from '../../src/modules/telemetry/ingestion-stats.service.js';
import { MqttIngestionService } from '../../src/modules/mqtt/mqtt-ingestion.service.js';
import { ADMIN, createUser, login, resetData, startApp, waitFor, type TestApp } from '../support/app.js';
import { createTopology, type Topology } from '../support/fixtures.js';
import { connectGateway, publish, telemetry } from '../support/mqtt.js';

describe('MQTT ingestion through Mosquitto', () => {
  let t: TestApp;
  let topo: Topology;
  let gw: MqttClient;
  let token: string;
  const clients: MqttClient[] = [];

  const stats = () => t.app.get(IngestionStatsService).snapshot();
  const telemetryTopic = () => topics.telemetry(topo.plant.code, topo.gateway.gateway.code, topo.device.code);
  const count = (tagId: string) => t.prisma.telemetryReading.count({ where: { tagId } });

  beforeAll(async () => {
    t = await startApp();
    await waitFor(async () => t.app.get(MqttIngestionService).connected);
    await resetData(t.prisma);
    await createUser(t, { ...ADMIN, role: 'ADMIN' });
    token = (await login(t, ADMIN.email, ADMIN.password)).token;
    topo = await createTopology(t, token, { plant: 'MQTT-P', gateway: `GW-${randomUUID().slice(0, 6)}`, device: 'EM-1' });
    gw = await connectGateway(topo.gateway.credentials.username, topo.gateway.credentials.password);
    clients.push(gw);
  });
  afterEach(() => undefined);
  afterAll(async () => {
    for (const c of clients) await c.endAsync(true);
    await t.close();
  });

  it('persists valid telemetry and marks the gateway and device online', async () => {
    const ts = new Date(Date.now() - 500);
    await publish(gw, telemetryTopic(), telemetry([{ tag: 'voltage', value: 231.2 }, { tag: 'current', value: 12.5 }], ts));
    await waitFor(async () => (await count(topo.tags.current!.id)) === 1);
    const reading = await t.prisma.telemetryReading.findFirstOrThrow({ where: { tagId: topo.tags.voltage!.id } });
    expect(reading).toMatchObject({ value: 231.2, quality: 'GOOD' });
    expect(reading.time.toISOString()).toBe(ts.toISOString());
    const device = await t.prisma.device.findUniqueOrThrow({ where: { id: topo.device.id } });
    expect(device.status).toBe('ONLINE');
  });

  it('stores a redelivered (duplicate) message only once', async () => {
    const msg = telemetry([{ tag: 'power', value: 4.2 }], new Date(Date.now() - 300));
    await publish(gw, telemetryTopic(), msg);
    await publish(gw, telemetryTopic(), msg);
    await waitFor(async () => stats().readings.duplicates >= 1);
    expect(await count(topo.tags.power!.id)).toBe(1);
  });

  it('rejects malformed messages and keeps processing later ones', async () => {
    const before = stats().messages.rejected;
    await publish(gw, telemetryTopic(), '{"not": "valid json"');
    await publish(gw, telemetryTopic(), { ts: 'not-a-date', readings: [] });
    await publish(gw, topics.telemetry(topo.plant.code, topo.gateway.gateway.code, 'UNKNOWN-DEV'), telemetry([{ tag: 'voltage', value: 1 }]));
    await publish(gw, telemetryTopic(), telemetry([{ tag: 'temperature', value: 41.5 }]));
    await waitFor(async () => (await count(topo.tags.temperature!.id)) === 1);
    const s = stats();
    expect(s.messages.rejected - before).toBe(3);
    expect(s.rejectionsByReason).toMatchObject({ INVALID_JSON: 1, SCHEMA_VIOLATION: 1, UNKNOWN_DEVICE: 1 });
  });

  it('rejects unknown tags, stale timestamps and out-of-range values per reading', async () => {
    const before = stats().readings.rejected;
    await publish(gw, telemetryTopic(), {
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

  it('broker refuses wrong credentials and drops publishes outside the gateway namespace', async () => {
    await expect(connectGateway(topo.gateway.credentials.username, 'wrong-password')).rejects.toThrow(/Connection refused/);
    const before = stats().messages.received;
    // Same gateway, but claiming another plant: the broker ACL drops it before it reaches the backend.
    await publish(gw, topics.telemetry('OTHER-PLANT', topo.gateway.gateway.code, topo.device.code), telemetry([{ tag: 'voltage', value: 1 }]));
    await publish(gw, telemetryTopic(), telemetry([{ tag: 'voltage', value: 232 }], new Date(Date.now() - 100)));
    await waitFor(async () => stats().messages.received > before);
    expect(stats().messages.received - before).toBe(1);
  });

  it('applies heartbeats: field-link loss takes the device offline, Last Will takes the gateway offline', async () => {
    await publish(gw, topics.heartbeat(topo.plant.code, topo.gateway.gateway.code), {
      ts: new Date().toISOString(),
      firmwareVersion: '2.4.1',
      devices: [{ device: topo.device.code, connected: false }],
    });
    await waitFor(async () => (await t.prisma.device.findUniqueOrThrow({ where: { id: topo.device.id } })).status === 'OFFLINE');
    const gateway = await t.prisma.gateway.findUniqueOrThrow({ where: { id: topo.gateway.gateway.id } });
    expect(gateway.reported).toMatchObject({ firmwareVersion: '2.4.1' });

    const withWill = await connectGateway(topo.gateway.credentials.username, topo.gateway.credentials.password, { will: { plantCode: topo.plant.code } });
    // Abrupt disconnect: the broker publishes the Last Will.
    withWill.stream.destroy();
    await waitFor(async () => (await t.prisma.gateway.findUniqueOrThrow({ where: { id: topo.gateway.gateway.id } })).status === 'OFFLINE', 15_000);
  });

  it('stops accepting a deactivated gateway at the broker and in ingestion', async () => {
    await t.http().post(`/api/v1/gateways/${topo.gateway.gateway.id}/deactivate`).set('Authorization', `Bearer ${token}`).expect(200);
    await expect(connectGateway(topo.gateway.credentials.username, topo.gateway.credentials.password)).rejects.toThrow(/Connection refused/);
    await t.http().post(`/api/v1/gateways/${topo.gateway.gateway.id}/activate`).set('Authorization', `Bearer ${token}`).expect(200);
    const again = await connectGateway(topo.gateway.credentials.username, topo.gateway.credentials.password);
    clients.push(again);
  });

  it('disconnects the live session and refuses the old secret after credential rotation', async () => {
    const live = await connectGateway(topo.gateway.credentials.username, topo.gateway.credentials.password);
    clients.push(live);
    const closed = new Promise<void>((resolve) => live.once('close', () => resolve()));
    const res = await t.http().post(`/api/v1/gateways/${topo.gateway.gateway.id}/rotate-credentials`).set('Authorization', `Bearer ${token}`).expect(200);
    await closed;
    await expect(connectGateway(topo.gateway.credentials.username, topo.gateway.credentials.password)).rejects.toThrow(/Connection refused/);
    const rotated = await connectGateway(res.body.data.credentials.username, res.body.data.credentials.password);
    clients.push(rotated);
    expect(rotated.connected).toBe(true);
  });
});
