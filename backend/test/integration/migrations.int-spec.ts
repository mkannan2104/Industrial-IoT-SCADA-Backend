import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL } from '../support/test-env.js';

/** The global setup applied every migration to a freshly created database; verify the result. */
describe('migrations on a clean database', () => {
  const db = new Client({ connectionString: TEST_DATABASE_URL });
  beforeAll(() => db.connect());
  afterAll(() => db.end());

  it('applies all migrations', async () => {
    const { rows } = await db.query<{ migration_name: string; finished_at: Date | null }>(
      'SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY migration_name',
    );
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.every((r) => r.finished_at !== null)).toBe(true);
  });

  it('turns telemetry_readings into a TimescaleDB hypertable partitioned on time', async () => {
    const { rows } = await db.query<{ hypertable_name: string; column_name: string }>(
      `SELECT h.hypertable_name, d.column_name
         FROM timescaledb_information.hypertables h
         JOIN timescaledb_information.dimensions d ON d.hypertable_name = h.hypertable_name
        WHERE h.hypertable_name = 'telemetry_readings'`,
    );
    expect(rows).toEqual([{ hypertable_name: 'telemetry_readings', column_name: 'time' }]);
  });

  it('enforces code formats and value constraints at the database level', async () => {
    await expect(db.query(`INSERT INTO plants (id, code, name, updated_at) VALUES (gen_random_uuid(), 'bad code', 'x', now())`)).rejects.toThrow(
      /plants_code_format/,
    );
    await expect(
      db.query(`INSERT INTO users (id, email, password_hash, full_name, role, updated_at) VALUES (gen_random_uuid(), 'UPPER@x.io', 'h', 'x', 'ADMIN', now())`),
    ).rejects.toThrow(/users_email_lowercase/);
  });

  it('keeps a tag in the same plant as its device (composite foreign key) and device codes globally unique', async () => {
    const p1 = (await db.query(`INSERT INTO plants (id, code, name, updated_at) VALUES (gen_random_uuid(), 'MIG-P1', 'p1', now()) RETURNING id`)).rows[0].id;
    const p2 = (await db.query(`INSERT INTO plants (id, code, name, updated_at) VALUES (gen_random_uuid(), 'MIG-P2', 'p2', now()) RETURNING id`)).rows[0].id;
    const insertDevice = (plantId: string) =>
      db.query(
        `INSERT INTO devices (id, plant_id, code, name, type, protocol, secret_hash, credentials_issued_at, updated_at)
         VALUES (gen_random_uuid(), $1, 'MIG-D', 'd', 'SENSOR', 'MQTT', repeat('a', 64), now(), now()) RETURNING id`,
        [plantId],
      );
    const device = (await insertDevice(p1)).rows[0].id;
    await expect(insertDevice(p2)).rejects.toThrow(/devices_code_key/);
    await expect(
      db.query(
        `INSERT INTO tags (id, device_id, plant_id, key, name, data_type, polling_interval_ms, updated_at)
         VALUES (gen_random_uuid(), $1, $2, 'mig-tag', 't', 'FLOAT', 1000, now())`,
        [device, p2],
      ),
    ).rejects.toThrow(/foreign key/);
    await db.query('DELETE FROM devices WHERE id = $1', [device]);
    await db.query('DELETE FROM plants WHERE id = ANY($1::uuid[])', [[p1, p2]]);
  });

  it('knows no gateways any more', async () => {
    const { rows } = await db.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_name = 'gateways'`);
    expect(rows).toEqual([]);
  });
});
