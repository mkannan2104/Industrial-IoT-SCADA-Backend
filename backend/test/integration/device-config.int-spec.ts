import type { MqttClient } from 'mqtt';
import { deviceConfigNoticeSchema, topics, type DeviceConfigDto, type DeviceConfigNotice } from '@industrix/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MqttIngestionService } from '../../src/modules/mqtt/mqtt-ingestion.service.js';
import { ADMIN, createUser, login, resetData, startApp, waitFor, type TestApp } from '../support/app.js';
import { createTopology, type Topology } from '../support/fixtures.js';
import { connectDevice, publish } from '../support/mqtt.js';

const basic = (username: string, password: string) => ({ Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` });

/**
 * Tag sources, field-bus rules and the device configuration feed (HTTP download + retained MQTT notice),
 * through the real API, database and broker.
 */
describe('Tag sources, bus rules and device configuration', () => {
  let t: TestApp;
  let topo: Topology;
  let token: string;
  let dev: MqttClient | undefined;
  const notices: DeviceConfigNotice[] = [];

  const auth = () => ({ Authorization: `Bearer ${token}` });
  const download = async (): Promise<DeviceConfigDto> =>
    (await t.http().get('/api/v1/device-config').set(basic(topo.device.credentials.username, topo.device.credentials.password)).expect(200)).body.data;
  const createDevice = (body: object) => t.http().post('/api/v1/devices').set(auth()).send({ plantId: topo.plant.id, name: 'Device', type: 'SENSOR', ...body });

  beforeAll(async () => {
    t = await startApp();
    await waitFor(async () => t.app.get(MqttIngestionService).connected);
    await resetData(t.prisma);
    await createUser(t, { ...ADMIN, role: 'ADMIN' });
    token = (await login(t, ADMIN.email, ADMIN.password)).token;
    topo = await createTopology(t, token, { plant: 'CFG-P', device: 'EM-1' });
  });
  afterAll(() => t.close());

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
    it('keeps one set of line settings and unique slave IDs per serial port', async () => {
      await createDevice({ code: 'RTU-1', protocol: 'MODBUS_RTU', protocolConfig: { serialPort: '/dev/ttyUSB0', baudRate: 9600, slaveId: 1 } }).expect(201);
      const clash = await createDevice({ code: 'RTU-2', protocol: 'MODBUS_RTU', protocolConfig: { serialPort: '/dev/ttyUSB0', baudRate: 19200, slaveId: 1 } }).expect(409);
      expect(clash.body.error.code).toBe('BUS_CONFLICT');
      expect(clash.body.error.details.map((d: { path: string }) => d.path)).toEqual(['protocolConfig.baudRate', 'protocolConfig.slaveId']);
      await createDevice({ code: 'RTU-2', protocol: 'MODBUS_RTU', protocolConfig: { serialPort: '/dev/ttyUSB0', baudRate: 9600, slaveId: 2 } }).expect(201);
      // Another port is another line.
      await createDevice({ code: 'RTU-3', protocol: 'MODBUS_RTU', protocolConfig: { serialPort: '/dev/ttyUSB1', baudRate: 19200, slaveId: 1 } }).expect(201);
    });

    it('treats RS-232 and RS-485 devices on the same port as one line', async () => {
      const clash = await createDevice({
        code: 'RS232-1',
        type: 'ENERGY_METER',
        protocol: 'RS232',
        protocolConfig: { serialPort: '/dev/ttyUSB0', baudRate: 19200, slaveId: 2 },
      }).expect(409);
      expect(clash.body.error.code).toBe('BUS_CONFLICT');
      expect(clash.body.error.details.map((d: { path: string }) => d.path)).toEqual(['protocolConfig.baudRate', 'protocolConfig.slaveId']);
      const ok = await createDevice({
        code: 'RS232-1',
        type: 'ENERGY_METER',
        protocol: 'RS232',
        protocolConfig: { serialPort: '/dev/ttyUSB0', baudRate: 9600, slaveId: 3 },
      }).expect(201);
      expect(ok.body.data.device.protocol).toBe('RS232');
    });

    it('rejects a second device on the same Modbus TCP unit, also when reactivating', async () => {
      const dup = await createDevice({ code: 'EM-DUP', protocol: 'MODBUS_TCP', protocolConfig: { host: '10.20.0.15', unitId: 1 } }).expect(409);
      expect(dup.body.error.details).toEqual([{ path: 'protocolConfig.unitId', message: 'Unit 1 at 10.20.0.15:502 is already used by EM-1' }]);

      await t.http().post(`/api/v1/devices/${topo.device.id}/deactivate`).set(auth()).expect(200);
      // A deactivated device gets no configuration; the console still shows it.
      await t.http().get('/api/v1/device-config').set(basic(topo.device.credentials.username, topo.device.credentials.password)).expect(403);
      expect((await t.http().get(`/api/v1/devices/${topo.device.id}/config`).set(auth()).expect(200)).body.data.isActive).toBe(false);

      const other = await createDevice({ code: 'EM-DUP', protocol: 'MODBUS_TCP', protocolConfig: { host: '10.20.0.15', unitId: 1 } }).expect(201);
      expect((await t.http().post(`/api/v1/devices/${topo.device.id}/activate`).set(auth()).expect(409)).body.error.code).toBe('BUS_CONFLICT');
      await t.http().post(`/api/v1/devices/${other.body.data.device.id}/deactivate`).set(auth()).expect(200);
      await t.http().post(`/api/v1/devices/${topo.device.id}/activate`).set(auth()).expect(200);
    });

    it('refuses to switch protocol family while tags are mapped', async () => {
      const res = await t
        .http()
        .patch(`/api/v1/devices/${topo.device.id}`)
        .set(auth())
        .send({ type: 'PLC', protocol: 'OPC_UA', protocolConfig: { endpointUrl: 'opc.tcp://10.20.0.15:4840' } })
        .expect(409);
      expect(res.body.error).toMatchObject({ code: 'TAGS_MAPPED', details: { count: 5 } });
      // Modbus TCP → Ethernet (register-mapped Modbus over TCP) keeps register addressing too.
      const eth = await t.http().patch(`/api/v1/devices/${topo.device.id}`).set(auth()).send({ protocol: 'ETHERNET', protocolConfig: { host: '10.20.0.15', port: 4000 } }).expect(200);
      expect(eth.body.data.protocol).toBe('ETHERNET');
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

  describe('device configuration', () => {
    beforeAll(async () => {
      dev = await connectDevice(topo.device.credentials.username, topo.device.credentials.password);
      dev.on('message', (topic, payload) => {
        if (topic === topics.config(topo.plant.code, topo.device.code)) notices.push(deviceConfigNoticeSchema.parse(JSON.parse(payload.toString('utf8'))));
      });
      const granted = await dev.subscribeAsync(topics.config(topo.plant.code, topo.device.code), { qos: 1 });
      if (granted[0]?.qos !== 1) throw new Error(`The broker did not grant the device its config topic: ${JSON.stringify(granted)}`);
    });
    afterAll(async () => {
      await dev?.endAsync(true);
    });

    it('serves the configuration to the device and the same content to users', async () => {
      const config = await download();
      expect(config).toMatchObject({
        plantCode: 'CFG-P',
        deviceCode: 'EM-1',
        type: 'ENERGY_METER',
        protocol: 'MODBUS_TCP',
        isActive: true,
        protocolConfig: { host: '10.20.0.15', port: 502, unitId: 1, timeoutMs: 1000 },
      });
      expect(config.version).toMatch(/^[a-f0-9]{64}$/);
      expect(config.tags.map((x) => x.key)).toEqual(['breaker', 'current', 'power', 'temperature', 'voltage']);
      expect(config.tags.find((x) => x.key === 'power')?.source).toMatchObject({ registerType: 'holding', address: 2, format: 'float32' });
      // The device's own configuration never mentions other devices.
      expect(JSON.stringify(config)).not.toContain('EM-DUP');

      const viewed = (await t.http().get(`/api/v1/devices/${topo.device.id}/config`).set(auth()).expect(200)).body.data;
      expect(viewed.version).toBe(config.version);
    });

    it('refuses other credentials, including another device\'s secret', async () => {
      await t.http().get('/api/v1/device-config').set(basic(topo.device.credentials.username, 'wrong-secret')).expect(401);
      await t.http().get('/api/v1/device-config').set(auth()).expect(401);
      await t.http().get('/api/v1/device-config').set(basic('RTU-1', topo.device.credentials.password)).expect(401);
      const failures = await t.prisma.auditLog.count({ where: { action: 'DEVICE_AUTH_FAILED' } });
      // A missing Basic header is refused before a device is named; the two wrong secrets are audited.
      expect(failures).toBe(2);
    });

    it('publishes a retained notice that follows configuration changes', async () => {
      const current = await download();
      await waitFor(async () => notices.at(-1)?.version === current.version, 15_000);

      await t.http().patch(`/api/v1/tags/${topo.tags.temperature!.id}`).set(auth()).send({ pollingIntervalMs: 5000 }).expect(200);
      const changed = await download();
      expect(changed.version).not.toBe(current.version);
      await waitFor(async () => notices.at(-1)?.version === changed.version, 15_000);

      // A late subscriber gets the retained notice immediately.
      const late = await connectDevice(topo.device.credentials.username, topo.device.credentials.password);
      const first = new Promise<DeviceConfigNotice>((resolve) => late.once('message', (_topic, payload) => resolve(deviceConfigNoticeSchema.parse(JSON.parse(payload.toString('utf8'))))));
      await late.subscribeAsync(topics.config(topo.plant.code, topo.device.code), { qos: 1 });
      expect((await first).version).toBe(changed.version);
      await late.endAsync(true);
    });

    it('does not let a device forge its own configuration notice', async () => {
      const before = notices.length;
      await publish(dev!, topics.config(topo.plant.code, topo.device.code), { version: 'f'.repeat(64), changedAt: new Date().toISOString() });
      // The ACL drops the publish; a real notice still arrives after a change.
      await t.http().patch(`/api/v1/tags/${topo.tags.current!.id}`).set(auth()).send({ pollingIntervalMs: 2000 }).expect(200);
      await waitFor(async () => notices.length > before, 15_000);
      expect(notices.slice(before).every((n) => n.version !== 'f'.repeat(64))).toBe(true);
    });
  });
});
