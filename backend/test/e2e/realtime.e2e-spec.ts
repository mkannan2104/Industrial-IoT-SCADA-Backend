import { JwtService } from '@nestjs/jwt';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ClientEvents, ServerEvents, type RoomAck } from '@industrix/contracts';
import { DeviceHealthService } from '../../src/modules/device-health/device-health.service.js';
import { ADMIN, createUser, login, resetData, startApp, type TestApp } from '../support/app.js';
import { createTopology, type Topology } from '../support/fixtures.js';
import { connectSocket, nextEvent, type ClientSocket } from '../support/socket.js';

const OPERATOR = { email: 'operator@test.local', password: 'Operator-Password-2026' };

describe('realtime socket authorization (e2e)', () => {
  let t: TestApp;
  let admin: string;
  let operator: string;
  let operatorId: string;
  let a: Topology;
  let b: Topology;
  const sockets: ClientSocket[] = [];
  const open = async (token?: string) => {
    const s = await connectSocket(t.baseUrl, token);
    sockets.push(s);
    return s;
  };
  const subscribe = (s: ClientSocket, plantId: unknown) =>
    s.timeout(5_000).emitWithAck(ClientEvents.PlantSubscribe, plantId as { plantId: string }) as Promise<RoomAck>;

  beforeAll(async () => {
    t = await startApp();
    await resetData(t.prisma);
    await createUser(t, { ...ADMIN, role: 'ADMIN' });
    admin = (await login(t, ADMIN.email, ADMIN.password)).token;
    a = await createTopology(t, admin, { plant: 'PLANT-A', gateway: 'GW-A1', device: 'METER-A1' });
    b = await createTopology(t, admin, { plant: 'PLANT-B', gateway: 'GW-B1', device: 'METER-B1' });
    operatorId = await createUser(t, { ...OPERATOR, role: 'OPERATOR', plantIds: [a.plant.id] });
    operator = (await login(t, OPERATOR.email, OPERATOR.password)).token;
  });
  afterEach(() => {
    for (const s of sockets.splice(0)) s.close();
  });
  afterAll(async () => {
    await t.close();
  });

  it('rejects connections without a valid token', async () => {
    await expect(connectSocket(t.baseUrl)).rejects.toThrow('UNAUTHORIZED');
    await expect(connectSocket(t.baseUrl, 'not-a-jwt')).rejects.toThrow('UNAUTHORIZED');
    const foreign = new JwtService({ secret: 'some-other-secret-some-other-secret' }).sign({ sub: operatorId, role: 'OPERATOR', typ: 'access' });
    await expect(connectSocket(t.baseUrl, foreign)).rejects.toThrow('UNAUTHORIZED');
  });

  it('validates subscribe payloads', async () => {
    const s = await open(operator);
    expect(await subscribe(s, { plantId: 'nope' })).toEqual({ ok: false, error: 'INVALID_PAYLOAD' });
    expect(await subscribe(s, 'garbage')).toEqual({ ok: false, error: 'INVALID_PAYLOAD' });
  });

  it('lets an operator join only assigned plants and sends the plant summary on join', async () => {
    const s = await open(operator);
    expect(await subscribe(s, { plantId: b.plant.id })).toEqual({ ok: false, error: 'FORBIDDEN' });
    const summary = nextEvent(s, ServerEvents.DashboardSummary, (e) => e.plantId === a.plant.id);
    expect(await subscribe(s, { plantId: a.plant.id })).toEqual({ ok: true, plantId: a.plant.id });
    expect(await summary).toMatchObject({ plantId: a.plant.id, devices: { total: 1 }, activeTags: 4 });
  });

  it('honours assignment changes made after the handshake', async () => {
    const s = await open(operator);
    await t.prisma.plantAssignment.deleteMany({ where: { userId: operatorId } });
    expect(await subscribe(s, { plantId: a.plant.id })).toEqual({ ok: false, error: 'FORBIDDEN' });
    await t.prisma.plantAssignment.create({ data: { userId: operatorId, plantId: a.plant.id } });
    expect(await subscribe(s, { plantId: a.plant.id })).toEqual({ ok: true, plantId: a.plant.id });
  });

  it('does not deliver another plant’s events', async () => {
    const s = await open(operator);
    await subscribe(s, { plantId: a.plant.id });
    const leaked: unknown[] = [];
    s.on(ServerEvents.DeviceStatus, (e) => {
      if (e.plantId !== a.plant.id) leaked.push(e);
    });
    const health = t.app.get(DeviceHealthService);
    await health.recordActivity(b.gateway.gateway.id, [b.device.id], new Date(), 'TEST');
    // Plant A's own transition must arrive; plant B's must not.
    const own = nextEvent(s, ServerEvents.DeviceStatus, (e) => e.deviceId === a.device.id);
    await health.recordActivity(a.gateway.gateway.id, [a.device.id], new Date(), 'TEST');
    await own;
    expect(leaked).toEqual([]);
  });

  it('emits auth:expired and disconnects when the access token expires', async () => {
    const shortLived = t.app.get(JwtService).sign({ sub: operatorId, role: 'OPERATOR', typ: 'access' }, { expiresIn: 2 });
    const s = await open(shortLived);
    const expired = nextEvent(s, ServerEvents.AuthExpired, () => true, 6_000);
    const disconnected = new Promise<string>((resolve) => s.once('disconnect', resolve));
    expect(await expired).toEqual({ reason: 'TOKEN_EXPIRED' });
    expect(await disconnected).toBe('io server disconnect');
  });
});
