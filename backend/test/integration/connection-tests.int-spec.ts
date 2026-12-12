import { randomUUID } from 'node:crypto';
import type { MqttClient } from 'mqtt';
import { diagnosticRequestSchema, topics, type ConnectionTestDto, type DiagnosticRequest } from '@industrix/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IngestionStatsService } from '../../src/modules/telemetry/ingestion-stats.service.js';
import { MqttIngestionService } from '../../src/modules/mqtt/mqtt-ingestion.service.js';
import { ADMIN, createUser, login, resetData, startApp, waitFor, type TestApp } from '../support/app.js';
import { createTopology, type Topology } from '../support/fixtures.js';
import { connectDevice, publish } from '../support/mqtt.js';

const TIMEOUT_SECONDS = 5;
const ts = () => new Date().toISOString();
const goOnline = (client: MqttClient, tp: Topology) =>
  publish(client, topics.heartbeat(tp.plant.code, tp.device.code), { ts: ts(), firmwareVersion: '2.4.1' });

/**
 * The whole downlink loop through the real broker: the API publishes a request, a fake device agent (an ordinary
 * MQTT client with the device's credentials) receives it on its own request topic and reports steps and a result.
 */
describe('Connection tests through Mosquitto', () => {
  let t: TestApp;
  let topo: Topology;
  let other: Topology;
  let token: string;
  let gw: MqttClient;
  const clients: MqttClient[] = [];
  const requests: DiagnosticRequest[] = [];

  const auth = () => ({ Authorization: `Bearer ${token}` });
  const start = (body: object) => t.http().post('/api/v1/connection-tests').set(auth()).send(body);
  const get = async (id: string): Promise<ConnectionTestDto> => (await t.http().get(`/api/v1/connection-tests/${id}`).set(auth()).expect(200)).body.data;
  const responseTopic = () => topics.diagnosticsResponse(topo.plant.code, topo.device.code);
  const nextRequest = (id: string) => waitFor(async () => requests.find((r) => r.requestId === id));

  /** Connects as the device and collects every connection-test request addressed to it. */
  async function connectAgent(plantCode: string, credentials: { username: string; password: string }): Promise<MqttClient> {
    const client = await connectDevice(credentials.username, credentials.password);
    clients.push(client);
    const requestTopic = topics.diagnosticsRequest(plantCode, credentials.username);
    client.on('message', (topic, payload) => {
      if (topic === requestTopic) requests.push(diagnosticRequestSchema.parse(JSON.parse(payload.toString('utf8'))));
    });
    const granted = await client.subscribeAsync(requestTopic, { qos: 1 });
    if (granted[0]?.qos !== 1) throw new Error(`The broker did not grant the device its request topic: ${JSON.stringify(granted)}`);
    return client;
  }

  beforeAll(async () => {
    t = await startApp({ CONNECTION_TEST_TIMEOUT_SECONDS: String(TIMEOUT_SECONDS) });
    await waitFor(async () => t.app.get(MqttIngestionService).connected);
    await resetData(t.prisma);
    await createUser(t, { ...ADMIN, role: 'ADMIN' });
    token = (await login(t, ADMIN.email, ADMIN.password)).token;
    topo = await createTopology(t, token, { plant: 'DIAG-P', device: 'EM-1' });
    other = await createTopology(t, token, { plant: 'DIAG-Q', device: 'EM-2' });
    gw = await connectAgent(topo.plant.code, topo.device.credentials);
  });
  afterAll(async () => {
    for (const c of clients) await c.endAsync(true);
    await t.close();
  });

  it('refuses to start while the device is unknown to the platform or offline', async () => {
    const never = await start({ deviceId: topo.device.id }).expect(409);
    expect(never.body.error.code).toBe('DEVICE_OFFLINE');
    expect(never.body.error.message).toContain('has not connected yet');

    await t.prisma.device.update({ where: { id: topo.device.id }, data: { status: 'OFFLINE' } });
    const offline = await start({ deviceId: topo.device.id }).expect(409);
    expect(offline.body.error.code).toBe('DEVICE_OFFLINE');
    expect(offline.body.error.message).toContain('is offline');
  });

  it('runs a test end to end: request → accepted → steps → result', async () => {
    await goOnline(gw, topo);
    await waitFor(async () => (await t.prisma.device.findUniqueOrThrow({ where: { id: topo.device.id } })).status === 'ONLINE');

    const res = await start({ deviceId: topo.device.id }).expect(202);
    const test: ConnectionTestDto = res.body.data;
    expect(test).toMatchObject({ status: 'PENDING', protocol: 'MODBUS_TCP', device: { code: 'EM-1' }, steps: [] });

    const request = await nextRequest(test.id);
    expect(request).toMatchObject({
      device: 'EM-1',
      protocol: 'MODBUS_TCP',
      config: { host: '10.20.0.15', port: 502, unitId: 1 },
      // Default target: the first active mapped tag by key.
      probe: { modbus: { functionCode: 3, address: 1, quantity: 1, format: 'uint16', scale: 0.01 }, tag: { key: 'current', unit: 'A' } },
    });
    expect(test.target).toBe('Tag current · Holding register 1 · uint16 · × 0.01');

    // Only one conversation per device (a serial line carries one at a time).
    expect((await start({ deviceId: topo.device.id }).expect(409)).body.error.code).toBe('TEST_IN_PROGRESS');

    await publish(gw, responseTopic(), { type: 'accepted', requestId: test.id, ts: ts() });
    await waitFor(async () => (await get(test.id)).status === 'RUNNING');
    await publish(gw, responseTopic(), { type: 'step', requestId: test.id, ts: ts(), step: { key: 'tcp.connect', label: 'TCP connect 10.20.0.15:502', status: 'running' } });
    await publish(gw, responseTopic(), { type: 'step', requestId: test.id, ts: ts(), step: { key: 'tcp.connect', label: 'TCP connect 10.20.0.15:502', status: 'passed', durationMs: 4 } });
    await publish(gw, responseTopic(), { type: 'step', requestId: test.id, ts: ts(), step: { key: 'modbus.read', label: 'Read holding register 0', status: 'running' } });
    await publish(gw, responseTopic(), { type: 'result', requestId: test.id, ts: ts(), ok: true, summary: 'Device answered in 12 ms', metrics: { latencyMs: 12 } });

    const done = await waitFor(async () => {
      const current = await get(test.id);
      return current.status === 'SUCCEEDED' ? current : null;
    });
    expect(done.steps.map((s) => [s.key, s.status])).toEqual([
      ['tcp.connect', 'passed'],
      ['modbus.read', 'passed'],
    ]);
    expect(done).toMatchObject({ summary: 'Device answered in 12 ms', metrics: { latencyMs: 12 }, error: null });
    expect(done.finishedAt).not.toBeNull();

    // Late or duplicated events after the end change nothing.
    await publish(gw, responseTopic(), { type: 'result', requestId: test.id, ts: ts(), ok: false, summary: 'late' });
    const audit = await waitFor(async () => {
      const rows = await t.prisma.auditLog.findMany({ where: { action: { in: ['DEVICE_CONNECTION_TEST_REQUESTED', 'DEVICE_CONNECTION_TEST_COMPLETED'] } } });
      return rows.length === 2 ? rows : null;
    });
    expect(audit.map((a) => a.action).toSorted()).toEqual(['DEVICE_CONNECTION_TEST_COMPLETED', 'DEVICE_CONNECTION_TEST_REQUESTED']);
    expect((await get(test.id)).summary).toBe('Device answered in 12 ms');
  });

  it('tests a saved RS-232 device like a Modbus RTU device and records the agent error', async () => {
    const created = await t
      .http()
      .post('/api/v1/devices')
      .set(auth())
      .send({
        plantId: topo.plant.id,
        code: 'SER-1',
        name: 'Serial meter',
        type: 'ENERGY_METER',
        protocol: 'RS232',
        protocolConfig: { serialPort: '/dev/ttyUSB0', baudRate: 19200, parity: 'even', slaveId: 7 },
      })
      .expect(201);
    const serial = await connectAgent(topo.plant.code, created.body.data.credentials);
    await publish(serial, topics.heartbeat(topo.plant.code, 'SER-1'), { ts: ts() });
    await waitFor(async () => (await t.prisma.device.findUniqueOrThrow({ where: { id: created.body.data.device.id } })).status === 'ONLINE');

    const res = await start({ deviceId: created.body.data.device.id }).expect(202);
    const test: ConnectionTestDto = res.body.data;
    expect(test).toMatchObject({ protocol: 'RS232', device: { code: 'SER-1' } });
    const request = await nextRequest(test.id);
    expect(request).toMatchObject({ device: 'SER-1', protocol: 'RS232' });
    expect(request.config).toEqual({ serialPort: '/dev/ttyUSB0', baudRate: 19200, dataBits: 8, parity: 'even', stopBits: 1, slaveId: 7, timeoutMs: 1000 });
    expect(request.probe.modbus).toMatchObject({ functionCode: 3, address: 0, quantity: 1 });

    const reply = topics.diagnosticsResponse(topo.plant.code, 'SER-1');
    await publish(serial, reply, { type: 'step', requestId: test.id, ts: ts(), step: { key: 'serial.open', label: 'Open /dev/ttyUSB0 19200 8E1', status: 'passed' } });
    await publish(serial, reply, { type: 'step', requestId: test.id, ts: ts(), step: { key: 'rs485.request', label: 'Read from slave 7', status: 'running' } });
    await publish(serial, reply, {
      type: 'result',
      requestId: test.id,
      ts: ts(),
      ok: false,
      summary: 'Slave 7 did not answer',
      error: { code: 'RS485_NO_RESPONSE', message: 'No reply within 1000 ms (3 attempts)', hint: 'Check A/B wiring, termination and the slave ID' },
    });
    const done = await waitFor(async () => {
      const current = await get(test.id);
      return current.status === 'FAILED' ? current : null;
    });
    expect(done.error).toEqual({ code: 'RS485_NO_RESPONSE', message: 'No reply within 1000 ms (3 attempts)', hint: 'Check A/B wiring, termination and the slave ID' });
    expect(done.steps.map((s) => [s.key, s.status])).toEqual([
      ['serial.open', 'passed'],
      ['rs485.request', 'failed'],
    ]);
  });

  it('tests an Ethernet device like Modbus TCP: default register, tag and register targets', async () => {
    const created = await t
      .http()
      .post('/api/v1/devices')
      .set(auth())
      .send({ plantId: topo.plant.id, code: 'ETH-1', name: 'Ethernet PLC', type: 'PLC', protocol: 'ETHERNET', protocolConfig: { host: '10.20.0.40', port: 4000 } })
      .expect(201);
    const eth = await connectAgent(topo.plant.code, created.body.data.credentials);
    await publish(eth, topics.heartbeat(topo.plant.code, 'ETH-1'), { ts: ts() });
    await waitFor(async () => (await t.prisma.device.findUniqueOrThrow({ where: { id: created.body.data.device.id } })).status === 'ONLINE');

    const res = await start({ deviceId: created.body.data.device.id }).expect(202);
    expect(res.body.data.target).toBe('Holding register 0');
    const request = await nextRequest(res.body.data.id);
    expect(request).toMatchObject({ device: 'ETH-1', protocol: 'ETHERNET', config: { host: '10.20.0.40', port: 4000, timeoutMs: 1000 } });
    await publish(eth, topics.diagnosticsResponse(topo.plant.code, 'ETH-1'), { type: 'result', requestId: res.body.data.id, ts: ts(), ok: true, summary: 'Connected' });
    await waitFor(async () => (await get(res.body.data.id)).status === 'SUCCEEDED');

    const tag = await t
      .http()
      .post('/api/v1/tags')
      .set(auth())
      .send({ deviceId: created.body.data.device.id, key: 'flow', name: 'Flow', dataType: 'FLOAT', pollingIntervalMs: 1000, source: { registerType: 'input', address: 8, format: 'uint16' } })
      .expect(201);
    const tagged = await start({ deviceId: created.body.data.device.id, target: { tagId: tag.body.data.id } }).expect(202);
    expect(tagged.body.data.target).toBe('Tag flow · Input register 8 · uint16');
    expect((await nextRequest(tagged.body.data.id)).probe.modbus).toMatchObject({ functionCode: 4, address: 8, quantity: 1 });
    await publish(eth, topics.diagnosticsResponse(topo.plant.code, 'ETH-1'), { type: 'result', requestId: tagged.body.data.id, ts: ts(), ok: true, summary: 'flow = 1' });
    await waitFor(async () => (await get(tagged.body.data.id)).status === 'SUCCEEDED');
  });

  it('reads the chosen tag, register or node, and rejects targets that do not fit', async () => {
    const tags = (await t.http().get(`/api/v1/tags?deviceId=${topo.device.id}&pageSize=50`).set(auth()).expect(200)).body.data;
    const power = tags.find((x: { key: string }) => x.key === 'power');
    const res = await start({ deviceId: topo.device.id, target: { tagId: power.id } }).expect(202);
    expect(res.body.data.target).toBe('Tag power · Holding register 2 · float32');
    const request = await nextRequest(res.body.data.id);
    expect(request.probe.modbus).toMatchObject({ functionCode: 3, address: 2, quantity: 2, format: 'float32', wordOrder: 'big' });
    await publish(gw, responseTopic(), { type: 'result', requestId: res.body.data.id, ts: ts(), ok: true, summary: 'power = 4.2 kW' });
    await waitFor(async () => (await get(res.body.data.id)).status === 'SUCCEEDED');

    const custom = await start({ deviceId: topo.device.id, target: { registerType: 'input', address: 30 } }).expect(202);
    expect(custom.body.data.target).toBe('Input register 30');
    expect((await nextRequest(custom.body.data.id)).probe.modbus).toMatchObject({ functionCode: 4, address: 30, quantity: 1 });
    await publish(gw, responseTopic(), { type: 'result', requestId: custom.body.data.id, ts: ts(), ok: true, summary: 'ok' });
    await waitFor(async () => (await get(custom.body.data.id)).status === 'SUCCEEDED');

    const wrong = await start({ deviceId: topo.device.id, target: { nodeId: 'ns=2;s=X' } }).expect(400);
    expect(wrong.body.error.details).toEqual([expect.objectContaining({ path: 'target.nodeId' })]);
  });

  it('only tests saved devices: the unsaved-settings request form is refused', async () => {
    const before = requests.length;
    await start({ protocol: 'OPC_UA', protocolConfig: { endpointUrl: 'opc.tcp://plc:4840' } }).expect(400);
    await start({ deviceId: topo.device.id, protocol: 'OPC_UA' }).expect(400);
    await start({ deviceId: randomUUID() }).expect(404);
    expect(requests.length).toBe(before);
  });

  it('times out when the agent never acknowledges', async () => {
    const test: ConnectionTestDto = (await start({ deviceId: topo.device.id }).expect(202)).body.data;
    await nextRequest(test.id);
    const done = await waitFor(
      async () => {
        const current = await get(test.id);
        return current.status === 'TIMED_OUT' ? current : null;
      },
      (TIMEOUT_SECONDS + 5) * 1000,
    );
    expect(done.error?.code).toBe('DEVICE_NO_ACK');
  });

  it('isolates devices at the broker and in the service', async () => {
    const intruder = await connectDevice(other.device.credentials.username, other.device.credentials.password);
    clients.push(intruder);
    // Another device may not read this device's requests …
    // (SUBACK 0x80; mqtt.js turns the refusal into an error.)
    await expect(intruder.subscribeAsync(topics.diagnosticsRequest(topo.plant.code, topo.device.code), { qos: 1 })).rejects.toThrow(/Subscribe error/);
    // … and a device may not forge requests, not even on its own request topic.
    const before = requests.length;
    await publish(gw, topics.diagnosticsRequest(topo.plant.code, topo.device.code), { requestId: randomUUID() });

    // A result for this device's test reported by another device is rejected.
    const test: ConnectionTestDto = (await start({ deviceId: topo.device.id }).expect(202)).body.data;
    await nextRequest(test.id);
    expect(requests.length).toBe(before + 1);
    await goOnline(intruder, other);
    const rejectedBefore = t.app.get(IngestionStatsService).snapshot().rejectionsByReason.UNKNOWN_REQUEST ?? 0;
    await publish(intruder, topics.diagnosticsResponse(other.plant.code, other.device.code), {
      type: 'result',
      requestId: test.id,
      ts: new Date().toISOString(),
      ok: true,
      summary: 'forged',
    });
    await waitFor(async () => (t.app.get(IngestionStatsService).snapshot().rejectionsByReason.UNKNOWN_REQUEST ?? 0) > rejectedBefore);
    expect((await get(test.id)).status).toBe('PENDING');
  });
});
