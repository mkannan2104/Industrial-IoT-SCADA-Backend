import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import pg from 'pg';
import { TEST_DATABASE_URL, TEST_DB_ADMIN_URL, TEST_DB_NAME } from '../support/test-env.js';

/**
 * Recreates the test database from nothing and applies every migration with `prisma migrate deploy`,
 * so each run also verifies that migrations work on a clean database.
 */
export default async function globalSetup(): Promise<void> {
  const admin = new pg.Client({ connectionString: TEST_DB_ADMIN_URL });
  try {
    await admin.connect();
  } catch (err) {
    throw new Error(
      `Test database is not reachable (${(err as Error).message}). Start it with: npm run infra:test:up (repository root)`,
    );
  }
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB_NAME} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB_NAME}`);
  } finally {
    await admin.end();
  }
  execFileSync(resolve(import.meta.dirname, '../../../node_modules/.bin/prisma'), ['migrate', 'deploy'], {
    cwd: resolve(import.meta.dirname, '../..'),
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: 'pipe',
  });
}
