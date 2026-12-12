import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, createUser, login, resetData, startApp, type TestApp } from '../support/app.js';
import { createTopology, type Topology } from '../support/fixtures.js';

const OPERATOR = { email: 'operator@test.local', password: 'Operator-Password-2026' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const basic = (username: string, password: string) => ({ Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` });

/**
 * RBAC, plant isolation, request validation and HTTP ingestion against the running application.
 * One topology is shared by the read-mostly tests below; tests that mutate use their own codes.
 */
describe('access control and validation (e2e)', () => {
  let t: TestApp;
  let admin: string;
  let operator: string;
  let a: Topology;
  let b: Topology;

  beforeAll(async () => {
    t = await startApp();
    await resetData(t.prisma);
    await createUser(t, { ...ADMIN, role: 'ADMIN' });
    admin = (await login(t, ADMIN.email, ADMIN.password)).token;
    a = await createTopology(t, admin, { plant: 'PLANT-A', device: 'METER-A1' });
    b = await createTopology(t, admin, { plant: 'PLANT-B', device: 'METER-B1' });
    await createUser(t, { ...OPERATOR, role: 'OPERATOR', plantIds: [a.plant.id] });
    operator = (await login(t, OPERATOR.email, OPERATOR.password)).token;
  });
  afterAll(async () => {
    await t.close();
  });

  describe('operator plant isolation', () => {
    it('lists only assigned plants, devices and tags', async () => {
      for (const path of ['plants', 'devices', 'tags']) {
        const res = await t.http().get(`/api/v1/${path}`).set(bearer(operator)).expect(200);
        // Plants are scoped by their own id; every other resource embeds its plant.
        const plantIds = new Set(res.body.data.map((r: { plant?: { id: string }; id: string }) => (path === 'plants' ? r.id : r.plant?.id)));
        expect([...plantIds], path).toEqual([a.plant.id]);
      }
    });

    it('hides out-of-scope resources as 404 and refuses explicit out-of-scope filters with 403', async () => {
      await t.http().get(`/api/v1/plants/${b.plant.id}`).set(bearer(operator)).expect(404);
      await t.http().get(`/api/v1/devices/${b.device.id}/config`).set(bearer(operator)).expect(404);
      await t.http().get(`/api/v1/devices/${b.device.id}`).set(bearer(operator)).expect(404);
      await t.http().get(`/api/v1/tags/${b.tags.voltage!.id}`).set(bearer(operator)).expect(404);
      const forbidden = await t.http().get(`/api/v1/devices?plantId=${b.plant.id}`).set(bearer(operator)).expect(403);
      expect(forbidden.body.error.code).toBe('FORBIDDEN');
      await t.http().get(`/api/v1/telemetry/latest?plantId=${b.plant.id}`).set(bearer(operator)).expect(403);
      await t.http().get(`/api/v1/dashboard/summary?plantId=${b.plant.id}`).set(bearer(operator)).expect(403);
    });

    it('does not serve history for tags of another plant', async () => {
      const to = new Date();
      const from = new Date(to.getTime() - 3_600_000);
      const q = `tagIds=${b.tags.voltage!.id}&from=${from.toISOString()}&to=${to.toISOString()}`;
      await t.http().get(`/api/v1/telemetry/history?${q}`).set(bearer(operator)).expect(404);
      await t.http().get(`/api/v1/telemetry/history?${q}`).set(bearer(admin)).expect(200);
    });

    it('denies operators every configuration and administration endpoint', async () => {
      const requests = {
        'POST /plants': () => t.http().post('/api/v1/plants').send({ code: 'PLANT-X', name: 'X' }),
        'PATCH /plants/:id': () => t.http().patch(`/api/v1/plants/${a.plant.id}`).send({ name: 'Renamed' }),
        'POST /devices': () => t.http().post('/api/v1/devices').send({ plantId: a.plant.id, code: 'DEV-X', name: 'X', type: 'SENSOR', protocol: 'MQTT' }),
        'POST /devices/:id/rotate-credentials': () => t.http().post(`/api/v1/devices/${a.device.id}/rotate-credentials`),
        'POST /devices/:id/deactivate': () => t.http().post(`/api/v1/devices/${a.device.id}/deactivate`),
        'POST /tags': () => t.http().post('/api/v1/tags').send({}),
        'GET /users': () => t.http().get('/api/v1/users'),
        'GET /audit-logs': () => t.http().get('/api/v1/audit-logs'),
        'GET /telemetry/ingestion-stats': () => t.http().get('/api/v1/telemetry/ingestion-stats'),
      };
      for (const [label, send] of Object.entries(requests)) {
        const res = await send().set(bearer(operator));
        expect(res.status, label).toBe(403);
      }
    });
  });

  describe('request validation', () => {
    it('returns 400 with field details', async () => {
      const res = await t.http().post('/api/v1/plants').set(bearer(admin)).send({ code: 'bad code!', name: '' }).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      const paths = res.body.error.details.map((d: { path: string }) => d.path);
      expect(paths).toEqual(expect.arrayContaining(['code', 'name']));
    });

    it('rejects inconsistent tag limits', async () => {
      const res = await t
        .http()
        .post('/api/v1/tags')
        .set(bearer(admin))
        .send({ deviceId: a.device.id, key: 'bad_limits', name: 'Bad', dataType: 'FLOAT', pollingIntervalMs: 1000, rangeMin: 10, rangeMax: 0 })
        .expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('returns 409 for duplicate codes', async () => {
      const res = await t.http().post('/api/v1/plants').set(bearer(admin)).send({ code: 'PLANT-A', name: 'Again' }).expect(409);
      expect(res.body.error.code).toBe('CONFLICT');
      await t
        .http()
        .post('/api/v1/tags')
        .set(bearer(admin))
        .send({ deviceId: a.device.id, key: 'voltage', name: 'Dup', dataType: 'FLOAT', pollingIntervalMs: 1000, source: { registerType: 'holding', address: 9 } })
        .expect(409);
    });

    it('rejects malformed ids and unknown resources', async () => {
      await t.http().get('/api/v1/plants/not-a-uuid').set(bearer(admin)).expect(400);
      await t.http().get('/api/v1/plants/00000000-0000-4000-8000-000000000000').set(bearer(admin)).expect(404);
    });

    it('rejects history ranges over the limit', async () => {
      const to = new Date();
      const from = new Date(to.getTime() - 40 * 86_400_000);
      await t
        .http()
        .get(`/api/v1/telemetry/history?tagIds=${a.tags.voltage!.id}&from=${from.toISOString()}&to=${to.toISOString()}`)
        .set(bearer(admin))
        .expect(400);
    });
  });

  describe('device credentials', () => {
    it('returns the secret once and never again', async () => {
      expect(a.device.credentials.password.length).toBeGreaterThanOrEqual(32);
      const fetched = await t.http().get(`/api/v1/devices/${a.device.id}`).set(bearer(admin)).expect(200);
      const listed = await t.http().get('/api/v1/devices').set(bearer(admin)).expect(200);
      const config = await t.http().get(`/api/v1/devices/${a.device.id}/config`).set(bearer(admin)).expect(200);
      const audits = await t.http().get('/api/v1/audit-logs?pageSize=100').set(bearer(admin)).expect(200);
      for (const body of [fetched.body, listed.body, config.body, audits.body]) {
        const text = JSON.stringify(body);
        expect(text).not.toContain(a.device.credentials.password);
        expect(text).not.toMatch(/secretHash/);
      }
    });
  });

  describe('HTTP ingestion', () => {
    it('accepts readings with device Basic auth and stores them', async () => {
      const res = await t
        .http()
        .post('/api/v1/ingest/telemetry')
        .set(basic(a.device.credentials.username, a.device.credentials.password))
        .send({ messageId: 'http-1', ts: new Date().toISOString(), readings: [{ tag: 'voltage', value: 231.4 }] })
        .expect(200);
      expect(res.body.data).toMatchObject({ accepted: 1 });
      const latest = await t.http().get(`/api/v1/telemetry/latest?deviceId=${a.device.id}`).set(bearer(operator)).expect(200);
      expect(latest.body.data.find((r: { tagId: string }) => r.tagId === a.tags.voltage!.id)).toMatchObject({ value: 231.4 });
    });

    it('rejects wrong credentials and user tokens', async () => {
      const body = { messageId: 'http-2', ts: new Date().toISOString(), readings: [{ tag: 'voltage', value: 230 }] };
      await t.http().post('/api/v1/ingest/telemetry').set(basic(a.device.credentials.username, 'wrong-secret')).send(body).expect(401);
      await t.http().post('/api/v1/ingest/telemetry').set(bearer(admin)).send(body).expect(401);
      await t.http().post('/api/v1/ingest/telemetry').set(basic('NO-SUCH-DEVICE', 'whatever')).send(body).expect(401);
    });

    it('writes only to the authenticated device, never to another one', async () => {
      // The body has no device field: a device named in the payload is ignored and cannot redirect the readings.
      await t
        .http()
        .post('/api/v1/ingest/telemetry')
        .set(basic(a.device.credentials.username, a.device.credentials.password))
        .send({ device: b.device.code, messageId: 'http-3', ts: new Date().toISOString(), readings: [{ tag: 'voltage', value: 230 }] })
        .expect(200);
      expect(await t.prisma.telemetryReading.count({ where: { tagId: b.tags.voltage!.id } })).toBe(0);
      // The other plant's device credentials only reach its own tags.
      const own = await t
        .http()
        .post('/api/v1/ingest/telemetry')
        .set(basic(b.device.credentials.username, b.device.credentials.password))
        .send({ messageId: 'http-3b', ts: new Date().toISOString(), readings: [{ tag: 'voltage', value: 229 }] })
        .expect(200);
      expect(own.body.data).toMatchObject({ accepted: 1 });
      expect(await t.prisma.telemetryReading.count({ where: { tagId: a.tags.voltage!.id, value: 229 } })).toBe(0);
    });

    it('rejects a deactivated device', async () => {
      await t.http().post(`/api/v1/devices/${b.device.id}/deactivate`).set(bearer(admin)).expect(200);
      const res = await t
        .http()
        .post('/api/v1/ingest/telemetry')
        .set(basic(b.device.credentials.username, b.device.credentials.password))
        .send({ messageId: 'http-3c', ts: new Date().toISOString(), readings: [{ tag: 'voltage', value: 228 }] })
        .expect(422);
      expect(res.body.error.code).toBe('INACTIVE_DEVICE');
      await t.http().post(`/api/v1/devices/${b.device.id}/activate`).set(bearer(admin)).expect(200);
    });

    it('validates the payload', async () => {
      await t
        .http()
        .post('/api/v1/ingest/telemetry')
        .set(basic(a.device.credentials.username, a.device.credentials.password))
        .send({ messageId: 'http-4', ts: 'yesterday', readings: [] })
        .expect(400);
    });
  });
});
