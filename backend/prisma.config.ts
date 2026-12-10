import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { defineConfig } from 'prisma/config';

// Prisma 7 does not load .env files. Load backend/.env then the repository .env,
// never overriding variables that are already set in the environment.
for (const file of [resolve(import.meta.dirname, '.env'), resolve(import.meta.dirname, '../.env')]) {
  if (!existsSync(file)) continue;
  for (const [key, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  // Optional so that `prisma generate` (a pure code generation step, e.g. in image builds) works without a
  // database. Commands that need a connection (migrate, db) fail with a clear error when it is missing.
  ...(process.env.DATABASE_URL ? { datasource: { url: process.env.DATABASE_URL } } : {}),
});
