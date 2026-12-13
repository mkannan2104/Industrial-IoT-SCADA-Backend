import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { buildConfig, type AppConfig } from '../../src/config/app-config.js';
import { createApp } from '../../src/bootstrap.js';
import { PrismaService } from '../../src/common/prisma/prisma.service.js';
import { PasswordService } from '../../src/modules/auth/password.service.js';
import { TEST_COLLECTOR, TEST_DATABASE_URL, TEST_JWT_SECRET, TEST_MQTT_SERVICE, TEST_MQTT_URL, TEST_ORIGIN } from './test-env.js';

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return buildConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'silent',
    DATABASE_URL: TEST_DATABASE_URL,
    DATABASE_POOL_SIZE: '5',
    CORS_ORIGINS: TEST_ORIGIN,
    SWAGGER_ENABLED: 'false',
    JWT_ACCESS_SECRET: TEST_JWT_SECRET,
    MQTT_URL: TEST_MQTT_URL,
    MQTT_SERVICE_USERNAME: TEST_MQTT_SERVICE.username,
    MQTT_SERVICE_PASSWORD: TEST_MQTT_SERVICE.password,
    COLLECTOR_USERNAME: TEST_COLLECTOR.username,
    COLLECTOR_PASSWORD: TEST_COLLECTOR.password,
    // Unique per app instance unless a test pins it (persistent-session tests do).
    MQTT_CLIENT_ID: `industrix-test-${randomUUID().slice(0, 8)}`,
    DEVICE_OFFLINE_TIMEOUT_SECONDS: '30',
    // Tests drive sweeps explicitly with controlled clocks.
    HEALTH_SWEEP_INTERVAL_MS: '60000',
    REALTIME_FLUSH_INTERVAL_MS: '200',
    ...overrides,
  });
}

export interface TestApp {
  app: INestApplication;
  config: AppConfig;
  prisma: PrismaService;
  baseUrl: string;
  http: () => ReturnType<typeof request>;
  close: () => Promise<void>;
}

/** Starts the full application on a random port against the test infrastructure. */
export async function startApp(overrides: Record<string, string> = {}): Promise<TestApp> {
  const config = testConfig(overrides);
  const app = await createApp(config, { bufferLogs: false });
  await app.listen(0, '127.0.0.1');
  const address: AddressInfo | string | null = app.getHttpServer().address();
  if (!address || typeof address === 'string') throw new Error('Test server is not listening on a TCP port');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    app,
    config,
    prisma: app.get(PrismaService),
    baseUrl,
    http: () => request(app.getHttpServer()),
    close: () => app.close(),
  };
}

/** Removes all rows (keeps schema and migrations). */
export async function resetData(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE connection_tests, telemetry_readings, tag_latest_values, connectivity_events, audit_logs, refresh_tokens, plant_assignments, tags, devices, plants, users CASCADE',
  );
}

export const ADMIN = { email: 'admin@test.local', password: 'Admin-Password-2026' };

export async function createUser(
  t: TestApp,
  u: { email: string; password: string; role: 'ADMIN' | 'OPERATOR'; fullName?: string; plantIds?: string[] },
): Promise<string> {
  const passwordHash = await t.app.get(PasswordService).hash(u.password);
  const user = await t.prisma.user.create({
    data: { email: u.email, passwordHash, role: u.role, fullName: u.fullName ?? u.email.split('@')[0]! },
  });
  if (u.plantIds?.length) await t.prisma.plantAssignment.createMany({ data: u.plantIds.map((plantId) => ({ userId: user.id, plantId })) });
  return user.id;
}

export async function login(t: TestApp, email: string, password: string): Promise<{ token: string; cookie: string }> {
  const res = await t.http().post('/api/v1/auth/login').send({ email, password }).expect(200);
  const rawCookies: unknown = res.headers['set-cookie'];
  const setCookie = Array.isArray(rawCookies) ? rawCookies.filter((c): c is string => typeof c === 'string') : [];
  const token: unknown = res.body.data.accessToken;
  const cookie = setCookie.find((c) => c.startsWith('ix_refresh='))?.split(';')[0];
  if (typeof token !== 'string' || !cookie) throw new Error('Login response lacks an access token or refresh cookie');
  return { token, cookie };
}

/** Polls until `fn` returns a truthy value or the timeout elapses. */
export async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 10_000, intervalMs = 100): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      last = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs} ms${last instanceof Error ? `: ${last.message}` : ''}`);
}
