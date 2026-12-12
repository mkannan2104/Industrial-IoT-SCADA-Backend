import { randomUUID } from 'node:crypto';
import type { MqttClient } from 'mqtt';
import { gatewayConfigNoticeSchema, topics, type GatewayConfigDto, type GatewayConfigNotice } from '@industrix/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MqttIngestionService } from '../../src/modules/mqtt/mqtt-ingestion.service.js';
import { ADMIN, createUser, login, resetData, startApp, waitFor, type TestApp } from '../support/app.js';
import { createTopology, type Topology } from '../support/fixtures.js';
import { connectGateway, publish } from '../support/mqtt.js';

const basic = (username: string, password: string) => ({ Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` });

/**
 * Tag sources, field-bus rules and the gateway configuration feed (HTTP download + retained MQTT notice),
 * through the real API, database and broker.
 */
describe('Tag sources, bus rules and gateway configuration', () => {
  let t: TestApp;
  let topo: Topology;
  let token: string;
  let gw: MqttClient;
  const notices: GatewayConfigNotice[] = [];

  const auth = () => ({ Authorization: `Bearer ${token}` });
  const download = async (): Promise<GatewayConfigDto> =>
    (await t.http().get('/api/v1/gateway-config').set(basic(topo.gateway.credentials.username, topo.gateway.credentials.password)).expect(200)).body.data;
  const createDevice = (body: object) => t.http().post('/api/v1/devices').set(auth()).send({ gatewayId: topo.gateway.gateway.id, name: 'Device', type: 'SENSOR', ...body });

  beforeAll(async () => {
    t = await startApp();
    await waitFor(async () => t.app.get(MqttIngestionService).connected);
    await resetData(t.prisma);
    await createUser(t, { ...ADMIN, role: 'ADMIN' });
    token = (await login(t, ADMIN.email, ADMIN.password)).token;
    topo = await createTopology(t, token, { plant: 'CFG-P', gateway: `GW-${randomUUID().slice(0, 6)}`, device: 'EM-1' });
    gw = await connectGateway(topo.gateway.credentials.username, topo.gateway.credentials.password);
    gw.on('message', (topic, payload) => {
      if (topic === topics.config(topo.plant.code, topo.gateway.gateway.code)) notices.push(gatewayConfigNoticeSchema.parse(JSON.parse(payload.toString('utf8'))));
    });
    const granted = await gw.subscribeAsync(topics.config(topo.plant.code, topo.gateway.gateway.code), { qos: 1 });
    if (granted[0]?.qos !== 1) throw new Error(`The broker did not grant the gateway its config topic: ${JSON.stringify(granted)}`);
  });
  afterAll(async () => {
    await gw.endAsync(true);
    await t.close();
  });

  describe('tag sources', () => {
    it('requires a source for Modbus tags and validates it against the data type', async () => {
      const base = { deviceId: topo.device.id, name: 'Breaker closed', pollingIntervalMs: 1000 };
      const missing = await t.http().post('/api/v1/tags').set(auth()).send({ ...base, key: 'breaker', dataType: 'BOOLEAN' }).expect(400);
      expect(missing.body.error.details).toEqual([{ path: 'source', message: 'Enter where the value comes from on the Modbus TCP device' }]);

      const wrong = await t.http().post('/api/v1/tags').set(auth()).send({ ...base, key: 'breaker', dataType: 'BOOLEAN', source: { registerType: 'holding', address: 5 } }).expect(400);
      expect(wrong.body.error.details).toEqual([{ path: 'source.format', message: 'Boolean tags need a coil, a discrete input or a register bit (format bool)' }]);

      const ok = await t.http().post('/api/v1/tags').set(auth()).send({ ...base, key: 'breaker', dataType: 'BOOLEAN', source: { registerType: 'coil', address: '5' } }).expect(201);
      expect(ok.body.data.source).toEqual({ registerType: 'coil', address: 5, format: 'bool', wordOrder: 'big', scale: 1, offset: 0 });
      expect(ok.body.data.device.protocol).toBe('MODBUS_TCP');
    });

    it('updates and clears a source', async () => {
      const updated = await t
        .http()
        .patch(`/api/v1/tags/${topo.tags.voltage!.id}`)
        .set(auth())
        .send({ source: { registerType: 'holding', address: 10, format: 'float32', wordOrder: 'little' } })
        .expect(200);
      expect(updated.body.data.source).toMatchObject({ address: 10, format: 'float32', wordOrder: 'little' });
      const cleared = await t.http().patch(`/api/v1/tags/${topo.tags.voltage!.id}`).set(auth()).send({ source: null }).expect(200);
      expect(cleared.body.data.source).toBeNull();
      await t.http().patch(`/api/v1/tags/${topo.tags.voltage!.id}`).set(auth()).send({ source: { registerType: 'holding', address: 0, scale: 0.1 } }).expect(200);
    });
  });

  describe('field-bus rules', () => {
    it('keeps one set of line settings and unique slave IDs per RS-485 port', async () => {
      await createDevice({ code: 'RTU-1', protocol: 'MODBUS_RTU', protocolConfig: { serialPort: '/dev/ttyUSB0', baudRate: 9600, slaveId: 1 } }).expect(201);
      const clash = await createDevice({ code: 'RTU-2', protocol: 'MODBUS_RTU', protocolConfig: { serialPort: '/dev/ttyUSB0', baudRate: 19200, slaveId: 1 } }).expect(409);
      expect(clash.body.error.code).toBe('BUS_CONFLICT');
      expect(clash.body.error.details.map((d: { path: string }) => d.path)).toEqual(['protocolConfig.baudRate', 'protocolConfig.slaveId']);
      await createDevice({ code: 'RTU-2', protocol: 'MODBUS_RTU', protocolConfig: { serialPort: '/dev/ttyUSB0', baudRate: 9600, slaveId: 2 } }).expect(201);
      // Another port is another line.
      await createDevice({ code: 'RTU-3', protocol: 'MODBUS_RTU', protocolConfig: { serialPort: '/dev/ttyUSB1', baudRate: 19200, slaveId: 1 } }).expect(201);
    });

    it('rejects a second device on the same Modbus TCP unit, also when reactivating', async () => {
      const dup = await createDevice({ code: 'EM-DUP', protocol: 'MODBUS_TCP', protocolConfig: { host: '10.20.0.15', unitId: 1 } }).expect(409);
      expect(dup.body.error.details).toEqual([{ path: 'protocolConfig.unitId', message: 'Unit 1 at 10.20.0.15:502 is already used by EM-1' }]);

      await t.http().post(`/api/v1/devices/${topo.device.id}/deactivate`).set(auth()).expect(200);
      const other = await createDevice({ code: 'EM-DUP', protocol: 'MODBUS_TCP', protocolConfig: { host: '10.20.0.15', unitId: 1 } }).expect(201);
      expect((await t.http().post(`/api/v1/devices/${topo.device.id}/activate`).set(auth()).expect(409)).body.error.code).toBe('BUS_CONFLICT');
      await t.http().post(`/api/v1/devices/${other.body.data.id}/deactivate`).set(auth()).expect(200);
      await t.http().post(`/api/v1/devices/${topo.device.id}/activate`).set(auth()).expect(200);
    });

    it('refuses to switch protocol family while tags are mapped', async () => {
      const res = await t
        .http()
        .patch(`/api/v1/devices/${topo.device.id}`)
        .set(auth())
        .send({ protocol: 'OPC_UA', protocolConfig: { endpointUrl: 'opc.tcp://10.20.0.15:4840' } })
        .expect(409);
      expect(res.body.error).toMatchObject({ code: 'TAGS_MAPPED', details: { count: 5 } });
      // Modbus TCP → RTU keeps register addressing.
      const rtu = await t
        .http()
        .patch(`/api/v1/devices/${topo.device.id}`)
        .set(auth())
        .send({ protocol: 'MODBUS_RTU', protocolConfig: { serialPort: '/dev/ttyUSB0', baudRate: 9600, slaveId: 9 } })
        .expect(200);
      expect(rtu.body.data.protocol).toBe('MODBUS_RTU');
      await t.http().patch(`/api/v1/devices/${topo.device.id}`).set(auth()).send({ protocol: 'MODBUS_TCP', protocolConfig: { host: '10.20.0.15', unitId: 1 } }).expect(200);
    });
  });

  describe('gateway configuration', () => {
    it('serves the configuration to the gateway and the same content to users', async () => {
      const config = await download();
      expect(config).toMatchObject({ plantCode: 'CFG-P', gatewayCode: topo.gateway.gateway.code });
      expect(config.version).toMatch(/^[a-f0-9]{64}$/);
      const em1 = config.devices.find((d) => d.code === 'EM-1');
      expect(em1).toMatchObject({ protocol: 'MODBUS_TCP', protocolConfig: { host: '10.20.0.15', port: 502, unitId: 1, timeoutMs: 1000 } });
      expect(em1?.tags.map((x) => x.key)).toEqual(['breaker', 'current', 'power', 'temperature', 'voltage']);
      expect(em1?.tags.find((x) => x.key === 'power')?.source).toMatchObject({ registerType: 'holding', address: 2, format: 'float32' });
      // Deactivated devices are not part of the configuration.
      expect(config.devices.map((d) => d.code)).not.toContain('EM-DUP');

      const viewed = (await t.http().get(`/api/v1/gateways/${topo.gateway.gateway.id}/config`).set(auth()).expect(200)).body.data;
      expect(viewed.version).toBe(config.version);
    });

    it('refuses other credentials', async () => {
      await t.http().get('/api/v1/gateway-config').set(basic(topo.gateway.credentials.username, 'wrong-secret')).expect(401);
      await t.http().get('/api/v1/gateway-config').set(auth()).expect(401);
    });

    it('publishes a retained notice that follows configuration changes', async () => {
      const current = await download();
      await waitFor(async () => notices.at(-1)?.version === current.version, 15_000);

      await t.http().patch(`/api/v1/tags/${topo.tags.temperature!.id}`).set(auth()).send({ pollingIntervalMs: 5000 }).expect(200);
      const changed = await download();
      expect(changed.version).not.toBe(current.version);
      await waitFor(async () => notices.at(-1)?.version === changed.version, 15_000);

      // A late subscriber gets the retained notice immediately.
      const late = await connectGateway(topo.gateway.credentials.username, topo.gateway.credentials.password);
      const first = new Promise<GatewayConfigNotice>((resolve) => late.once('message', (_topic, payload) => resolve(gatewayConfigNoticeSchema.parse(JSON.parse(payload.toString('utf8'))))));
      await late.subscribeAsync(topics.config(topo.plant.code, topo.gateway.gateway.code), { qos: 1 });
      expect((await first).version).toBe(changed.version);
      await late.endAsync(true);
    });

    it('does not let a gateway forge its own configuration notice', async () => {
      const before = notices.length;
      await publish(gw, topics.config(topo.plant.code, topo.gateway.gateway.code), { version: 'f'.repeat(64), changedAt: new Date().toISOString() });
      // The ACL drops the publish; a real notice still arrives after a change.
      await t.http().patch(`/api/v1/tags/${topo.tags.current!.id}`).set(auth()).send({ pollingIntervalMs: 2000 }).expect(200);
      await waitFor(async () => notices.length > before, 15_000);
      expect(notices.slice(before).every((n) => n.version !== 'f'.repeat(64))).toBe(true);
    });
  });
});
