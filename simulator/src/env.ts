import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

/** Loads the repository `.env` for local runs without overriding variables that are already set. */
export function loadEnvFiles(baseDir: string = process.cwd()): void {
  for (const file of [resolve(baseDir, '.env'), resolve(baseDir, '../.env')]) {
    if (!existsSync(file)) continue;
    for (const [key, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) {
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Environment variable ${name} is required (see .env.example)`);
  return value;
}
