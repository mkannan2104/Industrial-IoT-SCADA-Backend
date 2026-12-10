import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TelemetryRepository } from '../../src/modules/telemetry/telemetry.repository.js';
import { ADMIN, createUser, login, resetData, startApp, type TestApp } from '../support/app.js';
import { createTopology, type Topology } from '../support/fixtures.js';

describe('telemetry persistence (PostgreSQL/TimescaleDB)', () => {
  let t: TestApp;
  let topo: Topology;
  let repo: TelemetryRepository;

  beforeAll(async () => {
    t = await startApp({ MQTT_INGESTION_ENABLED: 'false' });
    repo = t.app.get(TelemetryRepository);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await resetData(t.prisma);
    await createUser(t, { ...ADMIN, role: 'ADMIN' });
    const { token } = await login(t, ADMIN.email, ADMIN.password);
    topo = await createTopology(t, token, { plant: 'PERSIST', gateway: 'GW-PERSIST', device: 'EM-1' });
  });

  it('is idempotent: re-inserting the same readings stores nothing new', async () => {
    const tagId = topo.tags.voltage!.id;
    const time = new Date(Date.now() - 1000);
    const first = await repo.insertReadings([{ tagId, time, value: 230, quality: 'GOOD' }], new Date());
    const second = await repo.insertReadings([{ tagId, time, value: 999, quality: 'BAD' }], new Date());
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(0);
    const rows = await t.prisma.telemetryReading.findMany({ where: { tagId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.value).toBe(230);
  });

  it('stores timestamps in UTC with millisecond precision', async () => {
    const tagId = topo.tags.current!.id;
    const time = new Date('2026-12-10T04:30:15.123Z');
    await repo.insertReadings([{ tagId, time: new Date(Date.now() - 2000), value: 1, quality: 'GOOD' }], new Date());
    await t.prisma.$executeRaw`INSERT INTO telemetry_readings (tag_id, time, value, quality) VALUES (${tagId}::uuid, ${'2026-12-10T10:00:15.123+05:30'}::timestamptz, 2, 'GOOD')`;
    const row = await t.prisma.telemetryReading.findUnique({ where: { tagId_time: { tagId, time } } });
    expect(row?.value).toBe(2);
  });

  it('only moves the latest value forward in time', async () => {
    const tagId = topo.tags.power!.id;
    const newer = new Date(Date.now() - 1000);
    const older = new Date(Date.now() - 60_000);
    await repo.insertReadings([{ tagId, time: newer, value: 10, quality: 'GOOD' }], new Date());
    await repo.insertReadings([{ tagId, time: older, value: 5, quality: 'GOOD' }], new Date());
    const latest = await t.prisma.tagLatestValue.findUnique({ where: { tagId } });
    expect(latest?.value).toBe(10);
    expect(latest?.time.toISOString()).toBe(newer.toISOString());
    expect(await t.prisma.telemetryReading.count({ where: { tagId } })).toBe(2);
  });

  it('handles several tags and readings per tag in one batch', async () => {
    const base = Date.now() - 10_000;
    const rows = [0, 1, 2].flatMap((i) =>
      Object.values(topo.tags).map((tag) => ({ tagId: tag.id, time: new Date(base + i * 1000), value: i, quality: 'GOOD' as const })),
    );
    const inserted = await repo.insertReadings(rows, new Date());
    expect(inserted).toHaveLength(12);
    const latest = await t.prisma.tagLatestValue.findMany();
    expect(latest).toHaveLength(4);
    expect(latest.every((l) => l.value === 2)).toBe(true);
  });
});
