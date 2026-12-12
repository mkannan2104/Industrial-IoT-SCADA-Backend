import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, createUser, login, resetData, startApp, type TestApp } from '../support/app.js';
import { connectDevice } from '../support/mqtt.js';

const OPERATOR = { email: 'devices-operator@test.local', password: 'Operator-Password-2026' };
const basic = (username: string, password: string) => ({ Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` });

/** Device lifecycle: every device is its own MQTT client that belongs to a plant. */
describe('devices (e2e)', () => {
  let t: TestApp;
  let token: string;
  let operatorToken: string;
  let plantId: string;
  const auth = () => ({ Authorization: `Bearer ${token}` });
  let nextHost = 1;
  /** Every device gets its own Modbus TCP host unless the test says otherwise, so the bus rules stay out of the way. */
  const create = (body: object) =>
    t
      .http()
      .post('/api/v1/devices')
      .set(auth())
      .send({ plantId, name: 'Device', type: 'ENERGY_METER', protocol: 'MODBUS_TCP', protocolConfig: { host: `10.1.0.${nextHost++}` }, ...body });

  beforeAll(async () => {
    t = await startApp({ MQTT_INGESTION_ENABLED: 'false' });
    await resetData(t.prisma);
    await createUser(t, { ...ADMIN, role: 'ADMIN' });
    token = (await login(t, ADMIN.email, ADMIN.password)).token;
    plantId = (await t.http().post('/api/v1/plants').set(auth()).send({ code: 'DEV-P', name: 'Device plant' }).expect(201)).body.data.id;
    await createUser(t, { ...OPERATOR, role: 'OPERATOR', plantIds: [plantId] });
    operatorToken = (await login(t, OPERATOR.email, OPERATOR.password)).token;
  });
  afterAll(() => t.close());

  describe('creation and credentials', () => {
    it('creates the device and returns its broker credentials exactly once', async () => {
      const res = await create({ code: 'CRED-1', metadata: { panel: 'MCC-2' } }).expect(201);
      const { device, credentials } = res.body.data;
      expect(device).toMatchObject({ code: 'CRED-1', plant: { id: plantId, code: 'DEV-P' }, status: 'UNKNOWN', tagCount: 0, metadata: { panel: 'MCC-2' } });
      expect(credentials).toMatchObject({ username: 'CRED-1', topicPrefix: 'industrix/v1/DEV-P/CRED-1/' });
      expect(credentials.password.length).toBeGreaterThanOrEqual(32);
      expect(device).not.toHaveProperty('gateway');

      // The issued secret works at the broker and over HTTP …
      const client = await connectDevice(credentials.username, credentials.password);
      await client.endAsync(true);
      await t.http().get('/api/v1/device-config').set(basic(credentials.username, credentials.password)).expect(200);

      // … and is never returned, stored in clear or audited afterwards.
      const row = await t.prisma.device.findUniqueOrThrow({ where: { code: 'CRED-1' } });
      expect(row.secretHash).toMatch(/^[a-f0-9]{64}$/);
      expect(row.secretHash).not.toBe(credentials.password);
      const bodies = [
        (await t.http().get(`/api/v1/devices/${device.id}`).set(auth()).expect(200)).body,
        (await t.http().get('/api/v1/devices').set(auth()).expect(200)).body,
        (await t.http().get('/api/v1/audit-logs?pageSize=100').set(auth()).expect(200)).body,
      ];
      for (const body of bodies) {
        const text = JSON.stringify(body);
        expect(text).not.toContain(credentials.password);
        expect(text).not.toContain(row.secretHash);
      }
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'DEVICE_CREATED', entityId: device.id } });
      expect(JSON.stringify(audit.details)).not.toContain(credentials.password);
      expect(device.credentialsIssuedAt).toBe(credentials.issuedAt);
    });

    it('rejects duplicate codes (globally unique), unknown and inactive plants', async () => {
      const dup = await create({ code: 'CRED-1' }).expect(409);
      expect(dup.body.error.details).toEqual([{ path: 'code', message: 'Already in use' }]);
      const other = (await t.http().post('/api/v1/plants').set(auth()).send({ code: 'DEV-Q', name: 'Other plant' }).expect(201)).body.data.id;
      await create({ code: 'CRED-1', plantId: other }).expect(409);
      await create({ code: 'GHOST-1', plantId: '00000000-0000-4000-8000-000000000000' }).expect(400);
      await t.http().post(`/api/v1/plants/${other}/deactivate`).set(auth()).expect(200);
      await create({ code: 'GHOST-2', plantId: other }).expect(409);
    });

    it('is reserved to administrators', async () => {
      const op = { Authorization: `Bearer ${operatorToken}` };
      await t.http().post('/api/v1/devices').set(op).send({ plantId, code: 'OP-1', name: 'x', type: 'SENSOR', protocol: 'MQTT' }).expect(403);
      const device = await t.prisma.device.findUniqueOrThrow({ where: { code: 'CRED-1' } });
      await t.http().post(`/api/v1/devices/${device.id}/rotate-credentials`).set(op).expect(403);
      await t.http().get(`/api/v1/devices/${device.id}/config`).set(op).expect(200);
    });
  });

  describe('type and protocol compatibility', () => {
    it('rejects a PLC on RS-232 at the protocol field', async () => {
      const res = await create({ code: 'PLC-BAD', type: 'PLC', protocol: 'RS232', protocolConfig: { serialPort: '/dev/ttyS1' } }).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(res.body.error.details).toEqual([expect.objectContaining({ path: 'protocol' })]);
      expect(await t.prisma.device.count({ where: { code: 'PLC-BAD' } })).toBe(0);
    });

    it('validates a patch against the merged stored and incoming type, protocol and settings', async () => {
      const made = (await create({ code: 'PATCH-1', type: 'ENERGY_METER', protocol: 'ETHERNET', protocolConfig: { host: '10.1.1.2', port: 4001 } }).expect(201)).body.data.device;
      // OPC UA is not offered for energy meters; sensors do not offer Ethernet (checked against the stored protocol).
      const bad = await t.http().patch(`/api/v1/devices/${made.id}`).set(auth()).send({ protocol: 'OPC_UA', protocolConfig: { endpointUrl: 'opc.tcp://10.1.0.2:4840' } }).expect(400);
      expect(bad.body.error.details).toEqual([expect.objectContaining({ path: 'protocol' })]);
      const sensor = await t.http().patch(`/api/v1/devices/${made.id}`).set(auth()).send({ type: 'SENSOR' }).expect(400);
      expect(sensor.body.error.details).toEqual([expect.objectContaining({ path: 'protocol' })]);
      // Incoming settings are validated against the stored protocol.
      const settings = await t.http().patch(`/api/v1/devices/${made.id}`).set(auth()).send({ protocolConfig: { host: 'not a host!', port: 4001 } }).expect(400);
      expect(settings.body.error.details).toEqual([expect.objectContaining({ path: 'protocolConfig.host' })]);
      // Type and protocol that fit together are accepted.
      const ok = await t.http().patch(`/api/v1/devices/${made.id}`).set(auth()).send({ type: 'PLC', protocolConfig: { host: '10.1.1.2', port: 5000 } }).expect(200);
      expect(ok.body.data).toMatchObject({ type: 'PLC', protocol: 'ETHERNET', protocolConfig: { host: '10.1.1.2', port: 5000, timeoutMs: 1000 } });
    });

    it('keeps code and plant immutable', async () => {
      const device = await t.prisma.device.findUniqueOrThrow({ where: { code: 'PATCH-1' } });
      const res = await t.http().patch(`/api/v1/devices/${device.id}`).set(auth()).send({ name: 'Renamed', code: 'PATCH-2', plantId: '00000000-0000-4000-8000-000000000000' });
      expect(res.status).toBe(200);
      const after = await t.prisma.device.findUniqueOrThrow({ where: { id: device.id } });
      expect(after).toMatchObject({ code: 'PATCH-1', plantId, name: 'Renamed' });
    });
  });

  describe('Ethernet devices', () => {
    it('creates an Ethernet device whose tags need a Modbus register source', async () => {
      const res = await create({ code: 'ETH-1', type: 'PLC', protocol: 'ETHERNET', protocolConfig: { host: '10.1.0.9', port: '4000' } }).expect(201);
      expect(res.body.data.device).toMatchObject({ protocol: 'ETHERNET', protocolConfig: { host: '10.1.0.9', port: 4000, unitId: 1, timeoutMs: 1000 } });
      const deviceId = res.body.data.device.id;
      const bare = await t.http().post('/api/v1/tags').set(auth()).send({ deviceId, key: 'flow', name: 'Flow', dataType: 'FLOAT', pollingIntervalMs: 1000 }).expect(400);
      expect(bare.body.error.details).toEqual([expect.objectContaining({ path: 'source' })]);
      const field = await t
        .http()
        .post('/api/v1/tags')
        .set(auth())
        .send({ deviceId, key: 'flow', name: 'Flow', dataType: 'FLOAT', pollingIntervalMs: 1000, source: { field: 'tank.level' } })
        .expect(400);
      expect(field.body.error.details).toEqual(expect.arrayContaining([expect.objectContaining({ path: expect.stringMatching(/^source\./) })]));
      const mapped = await t
        .http()
        .post('/api/v1/tags')
        .set(auth())
        .send({ deviceId, key: 'level', name: 'Level', dataType: 'FLOAT', pollingIntervalMs: 1000, source: { registerType: 'holding', address: 10, format: 'float32' } })
        .expect(201);
      expect(mapped.body.data.source).toMatchObject({ registerType: 'holding', address: 10, format: 'float32' });
      const cfg = await t.http().get(`/api/v1/devices/${deviceId}/config`).set(auth()).expect(200);
      expect(cfg.body.data.tags.map((x: { key: string }) => x.key)).toEqual(['level']);
    });

    it('rejects a second device on the same host:port:unit, across Modbus TCP and Ethernet', async () => {
      await create({ code: 'ETH-BUS-1', type: 'PLC', protocol: 'ETHERNET', protocolConfig: { host: '10.1.0.50', port: 502, unitId: 4 } }).expect(201);
      const dup = await create({ code: 'MB-BUS-1', type: 'PLC', protocol: 'MODBUS_TCP', protocolConfig: { host: '10.1.0.50', port: 502, unitId: 4 } }).expect(409);
      expect(dup.body.error.code).toBe('BUS_CONFLICT');
      await create({ code: 'MB-BUS-2', type: 'PLC', protocol: 'MODBUS_TCP', protocolConfig: { host: '10.1.0.50', port: 502, unitId: 5 } }).expect(201);
    });

    it('switches between Ethernet and the Modbus protocols with mapped tags, but not to OPC UA', async () => {
      const made = (await create({ code: 'ETH-FAM', type: 'ENERGY_METER', protocol: 'ETHERNET', protocolConfig: { host: '10.1.0.60', port: 4000 } }).expect(201)).body.data.device;
      await t
        .http()
        .post('/api/v1/tags')
        .set(auth())
        .send({ deviceId: made.id, key: 'pwr', name: 'Power', dataType: 'FLOAT', pollingIntervalMs: 1000, source: { registerType: 'holding', address: 1 } })
        .expect(201);
      const patch = (body: object) => t.http().patch(`/api/v1/devices/${made.id}`).set(auth()).send(body);
      expect((await patch({ protocol: 'MODBUS_TCP', protocolConfig: { host: '10.1.0.60', unitId: 1 } }).expect(200)).body.data.protocol).toBe('MODBUS_TCP');
      expect((await patch({ protocol: 'ETHERNET', protocolConfig: { host: '10.1.0.60', port: 4000 } }).expect(200)).body.data.protocol).toBe('ETHERNET');
      expect((await patch({ protocol: 'MODBUS_RTU', protocolConfig: { serialPort: '/dev/ttyUSB9', slaveId: 1 } }).expect(200)).body.data.protocol).toBe('MODBUS_RTU');
      expect((await patch({ protocol: 'ETHERNET', protocolConfig: { host: '10.1.0.60', port: 4000 } }).expect(200)).body.data.protocol).toBe('ETHERNET');
      const blocked = await patch({ type: 'PLC', protocol: 'OPC_UA', protocolConfig: { endpointUrl: 'opc.tcp://10.1.0.60:4840' } }).expect(409);
      expect(blocked.body.error.code).toBe('TAGS_MAPPED');
    });

    it('requires host and port', async () => {
      const res = await create({ code: 'ETH-2', type: 'PLC', protocol: 'ETHERNET', protocolConfig: { host: '10.1.0.9' } }).expect(400);
      expect(res.body.error.details).toEqual([expect.objectContaining({ path: 'protocolConfig.port' })]);
    });
  });

  describe('credential rotation', () => {
    it('issues a new secret once, audited, and the old one stops working everywhere', async () => {
      const made = (await create({ code: 'ROT-1' }).expect(201)).body.data;
      const old = made.credentials;
      const live = await connectDevice(old.username, old.password);
      const closed = new Promise<void>((resolve) => live.once('close', () => resolve()));

      const res = await t.http().post(`/api/v1/devices/${made.device.id}/rotate-credentials`).set(auth()).expect(200);
      const fresh = res.body.data.credentials;
      expect(fresh.username).toBe('ROT-1');
      expect(fresh.password).not.toBe(old.password);
      expect(Date.parse(res.body.data.device.credentialsIssuedAt)).toBeGreaterThanOrEqual(Date.parse(made.device.credentialsIssuedAt));
      await closed;

      await expect(connectDevice(old.username, old.password)).rejects.toThrow(/Connection refused/);
      await t.http().get('/api/v1/device-config').set(basic(old.username, old.password)).expect(401);
      const again = await connectDevice(fresh.username, fresh.password);
      await again.endAsync(true);
      await t.http().get('/api/v1/device-config').set(basic(fresh.username, fresh.password)).expect(200);

      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'DEVICE_CREDENTIALS_ROTATED', entityId: made.device.id } });
      expect(JSON.stringify(audit)).not.toContain(fresh.password);
      expect(JSON.stringify(audit)).not.toContain(old.password);
      const fetched = await t.http().get(`/api/v1/devices/${made.device.id}`).set(auth()).expect(200);
      expect(JSON.stringify(fetched.body)).not.toContain(fresh.password);
      await t.http().post('/api/v1/devices/00000000-0000-4000-8000-000000000000/rotate-credentials').set(auth()).expect(404);
    });

    it('keeps a deactivated device disabled at the broker after rotation', async () => {
      const made = (await create({ code: 'ROT-2' }).expect(201)).body.data;
      await t.http().post(`/api/v1/devices/${made.device.id}/deactivate`).set(auth()).expect(200);
      const res = await t.http().post(`/api/v1/devices/${made.device.id}/rotate-credentials`).set(auth()).expect(200);
      await expect(connectDevice('ROT-2', res.body.data.credentials.password)).rejects.toThrow(/Connection refused/);
      await t.http().post(`/api/v1/devices/${made.device.id}/activate`).set(auth()).expect(200);
      const client = await connectDevice('ROT-2', res.body.data.credentials.password);
      await client.endAsync(true);
    });
  });
});
