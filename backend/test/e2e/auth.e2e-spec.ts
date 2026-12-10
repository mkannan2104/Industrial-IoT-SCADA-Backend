import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, createUser, login, resetData, startApp, type TestApp } from '../support/app.js';
import { TEST_ORIGIN } from '../support/test-env.js';

const OPERATOR = { email: 'operator@test.local', password: 'Operator-Password-2026' };
const cookieOf = (res: { headers: Record<string, unknown> }) =>
  ((res.headers['set-cookie'] as string[] | undefined) ?? []).find((c) => c.startsWith('ix_refresh='));

describe('auth (e2e)', () => {
  let t: TestApp;

  // A fresh app per test: the in-memory login throttle (10/min per client) must not leak between tests.
  beforeEach(async () => {
    t = await startApp();
    await resetData(t.prisma);
    await createUser(t, { ...ADMIN, role: 'ADMIN' });
    await createUser(t, { ...OPERATOR, role: 'OPERATOR' });
  });
  afterEach(async () => {
    await t.close();
  });

  it('logs in, sets an httpOnly strict refresh cookie and never returns the password hash', async () => {
    const res = await t.http().post('/api/v1/auth/login').send({ email: ' Admin@Test.local ', password: ADMIN.password }).expect(200);
    expect(res.body.data.accessToken).toEqual(expect.any(String));
    expect(res.body.data.user).toMatchObject({ email: ADMIN.email, role: 'ADMIN' });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2/);
    const cookie = cookieOf(res)!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
  });

  it('rejects invalid credentials with one generic error and audits the attempt', async () => {
    const wrong = await t.http().post('/api/v1/auth/login').send({ email: ADMIN.email, password: 'not-the-password' }).expect(401);
    const unknown = await t.http().post('/api/v1/auth/login').send({ email: 'nobody@test.local', password: 'whatever-1A' }).expect(401);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(unknown.body.error).toMatchObject({ code: 'INVALID_CREDENTIALS', message: wrong.body.error.message });
    expect(wrong.body.error.requestId).toEqual(expect.any(String));
    expect(await t.prisma.auditLog.count({ where: { action: 'AUTH_LOGIN_FAILED' } })).toBe(2);
  });

  it('rejects requests without, or with a tampered, bearer token', async () => {
    await t.http().get('/api/v1/auth/me').expect(401);
    const { token } = await login(t, ADMIN.email, ADMIN.password);
    const tampered = `${token.slice(0, -4)}AAAA`;
    await t.http().get('/api/v1/auth/me').set('Authorization', `Bearer ${tampered}`).expect(401);
    await t.http().get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`).expect(200);
  });

  it('rejects the token of a user deactivated after sign-in', async () => {
    const { token } = await login(t, OPERATOR.email, OPERATOR.password);
    await t.prisma.user.update({ where: { email: OPERATOR.email }, data: { isActive: false } });
    await t.http().get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`).expect(401);
  });

  it('rotates the refresh token and detects reuse of a rotated token', async () => {
    const { cookie } = await login(t, ADMIN.email, ADMIN.password);
    const first = await t.http().post('/api/v1/auth/refresh').set('Cookie', cookie).set('Origin', TEST_ORIGIN).expect(200);
    const rotated = cookieOf(first)!.split(';')[0]!;
    expect(rotated).not.toBe(cookie);
    expect(first.body.data.accessToken).toEqual(expect.any(String));

    // Move the original token's revocation out of the concurrent-refresh grace window, then replay it.
    const familyId = (await t.prisma.refreshToken.findFirstOrThrow({ where: { revokedAt: { not: null } } })).familyId;
    await t.prisma.refreshToken.updateMany({ where: { familyId, revokedAt: { not: null } }, data: { revokedAt: new Date(Date.now() - 60_000) } });
    const replay = await t.http().post('/api/v1/auth/refresh').set('Cookie', cookie).set('Origin', TEST_ORIGIN).expect(401);
    expect(replay.body.error.code).toBe('SESSION_INVALID');

    // The whole family is revoked: the legitimately rotated token no longer works either.
    await t.http().post('/api/v1/auth/refresh').set('Cookie', rotated).set('Origin', TEST_ORIGIN).expect(401);
    // Both replays present revoked tokens, and each is audited as reuse.
    expect(await t.prisma.auditLog.count({ where: { action: 'AUTH_REFRESH_REUSE_DETECTED' } })).toBe(2);
  });

  it('refuses cookie endpoints from an untrusted origin', async () => {
    const { cookie } = await login(t, ADMIN.email, ADMIN.password);
    const res = await t.http().post('/api/v1/auth/refresh').set('Cookie', cookie).set('Origin', 'https://evil.example').expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('logout revokes the session', async () => {
    const { cookie } = await login(t, ADMIN.email, ADMIN.password);
    const res = await t.http().post('/api/v1/auth/logout').set('Cookie', cookie).set('Origin', TEST_ORIGIN).expect(204);
    expect(cookieOf(res)).toMatch(/Expires=Thu, 01 Jan 1970|Max-Age=0/);
    await t.http().post('/api/v1/auth/refresh').set('Cookie', cookie).set('Origin', TEST_ORIGIN).expect(401);
  });

  it('changes the password, signs out other sessions and keeps the current one', async () => {
    const current = await login(t, OPERATOR.email, OPERATOR.password);
    const other = await login(t, OPERATOR.email, OPERATOR.password);
    const auth = { Authorization: `Bearer ${current.token}` };

    const wrong = await t
      .http()
      .post('/api/v1/auth/change-password')
      .set(auth)
      .send({ currentPassword: 'Wrong-Password-1', newPassword: 'Brand-New-Password-1' })
      .expect(400);
    expect(wrong.body.error.details).toEqual([expect.objectContaining({ path: 'currentPassword' })]);

    const weak = await t.http().post('/api/v1/auth/change-password').set(auth).send({ currentPassword: OPERATOR.password, newPassword: 'short' }).expect(400);
    expect(weak.body.error.code).toBe('VALIDATION_FAILED');

    await t
      .http()
      .post('/api/v1/auth/change-password')
      .set(auth)
      .set('Cookie', current.cookie)
      .send({ currentPassword: OPERATOR.password, newPassword: 'Brand-New-Password-1' })
      .expect(204);

    await t.http().post('/api/v1/auth/refresh').set('Cookie', other.cookie).set('Origin', TEST_ORIGIN).expect(401);
    await t.http().post('/api/v1/auth/refresh').set('Cookie', current.cookie).set('Origin', TEST_ORIGIN).expect(200);
    await t.http().post('/api/v1/auth/login').send({ email: OPERATOR.email, password: OPERATOR.password }).expect(401);
    await t.http().post('/api/v1/auth/login').send({ email: OPERATOR.email, password: 'Brand-New-Password-1' }).expect(200);
  });
});

describe('auth rate limiting (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startApp();
    await resetData(t.prisma);
  });
  afterAll(async () => {
    await t.close();
  });

  it('limits login attempts per client to 10 per minute', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await t.http().post('/api/v1/auth/login').send({ email: 'nobody@test.local', password: 'guess-guess-1A' });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
    const limited = await t.http().post('/api/v1/auth/login').send({ email: 'nobody@test.local', password: 'x' }).expect(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
  });
});
