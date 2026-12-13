import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { codeSchema } from '@industrix/contracts';
import { z } from 'zod';

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const;

export const url = (label: string, protocols: readonly string[]) =>
  z
    .string({ error: `${label} is required` })
    .trim()
    .refine((v) => {
      if (!URL.canParse(v)) return false;
      return protocols.includes(new URL(v).protocol);
    }, `${label} must be an absolute URL starting with ${protocols.map((p) => `${p}//`).join(' or ')}`);

const envSchema = z.object({
  INDUSTRIX_API_URL: url('INDUSTRIX_API_URL', ['http:', 'https:']),
  INDUSTRIX_MQTT_URL: url('INDUSTRIX_MQTT_URL', ['mqtt:', 'mqtts:', 'ws:', 'wss:']),
  INDUSTRIX_DEVICE_CODE: codeSchema,
  INDUSTRIX_DEVICE_SECRET: z.string({ error: 'INDUSTRIX_DEVICE_SECRET is required' }).min(1, 'INDUSTRIX_DEVICE_SECRET is required'),
  INDUSTRIX_HEARTBEAT_SECONDS: z.coerce.number().int().min(5, 'INDUSTRIX_HEARTBEAT_SECONDS must be at least 5').max(3600).default(30),
  INDUSTRIX_LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  INDUSTRIX_OPCUA_PASSWORD: z.string().min(1).optional(),
});

export interface AgentConfig {
  apiUrl: string;
  mqttUrl: string;
  deviceCode: string;
  deviceSecret: string;
  heartbeatSeconds: number;
  logLevel: (typeof LOG_LEVELS)[number];
  opcUaPassword: string | undefined;
}

export class EnvError extends Error {
  readonly issues: string[];

  constructor(issues: string[], subject = 'agent') {
    super(`Invalid ${subject} configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'EnvError';
    this.issues = issues;
  }
}

/** Empty variables (as produced by `${VAR:-}` in Compose) count as unset. */
export function withoutEmpty(source: Record<string, string | undefined>): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v !== ''));
}

export function parseAgentConfig(source: Record<string, string | undefined>): AgentConfig {
  const parsed = envSchema.safeParse(withoutEmpty(source));
  if (!parsed.success) {
    throw new EnvError(parsed.error.issues.map((i) => `${i.path.join('.') || 'environment'}: ${i.message}`));
  }
  const e = parsed.data;
  return {
    apiUrl: e.INDUSTRIX_API_URL.replace(/\/+$/, ''),
    mqttUrl: e.INDUSTRIX_MQTT_URL,
    deviceCode: e.INDUSTRIX_DEVICE_CODE,
    deviceSecret: e.INDUSTRIX_DEVICE_SECRET,
    heartbeatSeconds: e.INDUSTRIX_HEARTBEAT_SECONDS,
    logLevel: e.INDUSTRIX_LOG_LEVEL,
    opcUaPassword: e.INDUSTRIX_OPCUA_PASSWORD,
  };
}

/**
 * Loads a local .env (current directory, then the repository root) without overriding variables that are already
 * set; only keys with one of `prefixes` (default INDUSTRIX_) are taken. Optional: in containers the variables come
 * from the environment.
 */
export function loadDotEnv(directories: readonly string[], env: NodeJS.ProcessEnv = process.env, prefixes: readonly string[] = ['INDUSTRIX_']): string[] {
  const loaded: string[] = [];
  for (const dir of directories) {
    const file = resolve(dir, '.env');
    if (!existsSync(file)) continue;
    for (const [key, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) {
      if (prefixes.some((p) => key.startsWith(p)) && env[key] === undefined) env[key] = value;
    }
    loaded.push(file);
  }
  return loaded;
}
