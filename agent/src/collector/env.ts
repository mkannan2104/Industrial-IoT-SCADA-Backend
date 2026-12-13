import { z } from 'zod';
import { EnvError, LOG_LEVELS, url, withoutEmpty } from '../env.js';

const envSchema = z.object({
  INDUSTRIX_API_URL: url('INDUSTRIX_API_URL', ['http:', 'https:']),
  INDUSTRIX_MQTT_URL: url('INDUSTRIX_MQTT_URL', ['mqtt:', 'mqtts:', 'ws:', 'wss:']),
  COLLECTOR_USERNAME: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'COLLECTOR_USERNAME may contain letters, digits, ".", "_" and "-" (at most 64)')
    .default('industrix-collector'),
  COLLECTOR_PASSWORD: z.string({ error: 'COLLECTOR_PASSWORD is required' }).min(1, 'COLLECTOR_PASSWORD is required'),
  COLLECTOR_MAX_TESTS: z.coerce.number().int().min(1, 'COLLECTOR_MAX_TESTS must be at least 1').max(64, 'COLLECTOR_MAX_TESTS must be at most 64').default(4),
  COLLECTOR_HEALTH_FILE: z.string().trim().min(1).optional(),
  INDUSTRIX_LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  INDUSTRIX_OPCUA_PASSWORD: z.string().min(1).optional(),
});

export interface CollectorConfig {
  apiUrl: string;
  mqttUrl: string;
  username: string;
  password: string;
  maxTests: number;
  /** When set, the collector touches this file every 10 s (container health check). */
  healthFile: string | undefined;
  logLevel: (typeof LOG_LEVELS)[number];
  opcUaPassword: string | undefined;
}

export function parseCollectorConfig(source: Record<string, string | undefined>): CollectorConfig {
  const parsed = envSchema.safeParse(withoutEmpty(source));
  if (!parsed.success) {
    throw new EnvError(
      parsed.error.issues.map((i) => `${i.path.join('.') || 'environment'}: ${i.message}`),
      'collector',
    );
  }
  const e = parsed.data;
  return {
    apiUrl: e.INDUSTRIX_API_URL.replace(/\/+$/, ''),
    mqttUrl: e.INDUSTRIX_MQTT_URL,
    username: e.COLLECTOR_USERNAME,
    password: e.COLLECTOR_PASSWORD,
    maxTests: e.COLLECTOR_MAX_TESTS,
    healthFile: e.COLLECTOR_HEALTH_FILE,
    logLevel: e.INDUSTRIX_LOG_LEVEL,
    opcUaPassword: e.INDUSTRIX_OPCUA_PASSWORD,
  };
}
