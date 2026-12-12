import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { topics } from '@industrix/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { MqttIngestionService } from '../../src/modules/mqtt/mqtt-ingestion.service.js';
import { IngestionStatsService } from '../../src/modules/telemetry/ingestion-stats.service.js';
import { ADMIN, createUser, login, resetData, startApp, waitFor, type TestApp } from '../support/app.js';
import { createTopology } from '../support/fixtures.js';
import { connectDevice, publish, telemetry } from '../support/mqtt.js';
import { MOSQUITTO_TEST_CONTAINER } from '../support/test-env.js';

/**
 * Retained messages of earlier test files (Last Wills) make a freshly started backend look up their device codes
 * before this file resets the database; fresh codes keep those stale registry entries out of the way.
 */
const uniqueDeviceCode = () => `EM-${randomUUID().slice(0, 6)}`;

describe('MQTT resilience', () => {
  const apps: TestApp[] = [];
  afterAll(async () => {
    for (const a of apps) await a.close();
  });

  it('delivers messages published while the backend was down (persistent session, at-least-once)', async () => {
    const clientId = `industrix-test-durable-${randomUUID().slice(0, 6)}`;
    const first = await startApp({ MQTT_CLIENT_ID: clientId });
    apps.push(first);
    await waitFor(async () => first.app.get(MqttIngestionService).connected);
    await resetData(first.prisma);
    await createUser(first, { ...ADMIN, role: 'ADMIN' });
    const { token } = await login(first, ADMIN.email, ADMIN.password);
    const topo = await createTopology(first, token, { plant: 'DURABLE', device: uniqueDeviceCode() });
    await first.close();
    apps.pop();

    const gw = await connectDevice(topo.device.credentials.username, topo.device.credentials.password);
    const base = Date.now() - 5_000;
    for (let i = 0; i < 5; i++) {
      await publish(gw, topics.telemetry(topo.plant.code, topo.device.code), telemetry([{ tag: 'voltage', value: 230 + i }], new Date(base + i * 1000)));
    }
    await gw.endAsync();

    const second = await startApp({ MQTT_CLIENT_ID: clientId });
    apps.push(second);
    await waitFor(async () => (await second.prisma.telemetryReading.count({ where: { tagId: topo.tags.voltage!.id } })) === 5, 20_000);
    const values = await second.prisma.telemetryReading.findMany({ where: { tagId: topo.tags.voltage!.id }, orderBy: { time: 'asc' }, select: { value: true } });
    expect(values.map((v) => v.value)).toEqual([230, 231, 232, 233, 234]);
  });

  it('reconnects to the broker after an outage and resumes ingestion', async () => {
    const t = await startApp();
    apps.push(t);
    const ingestion = t.app.get(MqttIngestionService);
    await waitFor(async () => ingestion.connected);
    await resetData(t.prisma);
    await createUser(t, { ...ADMIN, role: 'ADMIN' });
    const { token } = await login(t, ADMIN.email, ADMIN.password);
    const topo = await createTopology(t, token, { plant: 'OUTAGE', device: uniqueDeviceCode() });

    // Broker outage. The test broker keeps its state on tmpfs, so a restart also wipes provisioned devices.
    execFileSync('docker', ['restart', MOSQUITTO_TEST_CONTAINER], { stdio: 'pipe' });
    await waitFor(async () => !ingestion.connected || t.app.get(IngestionStatsService).snapshot().broker.reconnects > 0, 20_000);
    await waitFor(async () => ingestion.connected, 30_000, 250);
    expect(t.app.get(IngestionStatsService).snapshot().broker.reconnects).toBeGreaterThanOrEqual(1);

    // Re-provision (rotation is idempotent on the broker side) and verify end-to-end ingestion resumed.
    const rotated = await waitFor(async () => {
      const res = await t.http().post(`/api/v1/devices/${topo.device.id}/rotate-credentials`).set('Authorization', `Bearer ${token}`);
      return res.status === 200 ? res.body.data.credentials : null;
    }, 20_000, 500);
    const gw = await connectDevice(rotated.username, rotated.password);
    await publish(gw, topics.telemetry(topo.plant.code, topo.device.code), telemetry([{ tag: 'current', value: 15 }]));
    await waitFor(async () => (await t.prisma.telemetryReading.count({ where: { tagId: topo.tags.current!.id } })) === 1, 15_000);
    await gw.endAsync();
  });
});
