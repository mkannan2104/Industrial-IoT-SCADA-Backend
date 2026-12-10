import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { defineConfig, env } from 'prisma/config';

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
  datasource: {
    url: env('DATABASE_URL'),
  },
});
