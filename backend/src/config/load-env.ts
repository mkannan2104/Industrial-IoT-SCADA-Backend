import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

/**
 * Loads `.env` files for local development without overriding variables that are already set
 * (container/orchestrator environment always wins). Searches the working directory and the repository root.
 */
export function loadEnvFiles(baseDir: string = process.cwd()): string[] {
  const loaded: string[] = [];
  for (const file of [resolve(baseDir, '.env'), resolve(baseDir, '../.env')]) {
    if (!existsSync(file)) continue;
    for (const [key, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) {
      if (process.env[key] === undefined) process.env[key] = value;
    }
    loaded.push(file);
  }
  return loaded;
}
