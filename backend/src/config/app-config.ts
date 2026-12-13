import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must be a postgres:// URL'),
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  /** Browser origins allowed to call the API (comma-separated). Also used for the Origin check on cookie endpoints. */
  CORS_ORIGINS: z
    .string()
    .transform((s) => s.split(',').map((o) => o.trim()).filter(Boolean))
    .pipe(z.array(z.url()).min(1)),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  SWAGGER_ENABLED: bool.default(true),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  COOKIE_SECURE: bool.default(false),
  MQTT_URL: z.string().regex(/^mqtts?:\/\//, 'MQTT_URL must be mqtt:// or mqtts://'),
  MQTT_SERVICE_USERNAME: z.string().min(1),
  MQTT_SERVICE_PASSWORD: z.string().min(12, 'MQTT_SERVICE_PASSWORD must be at least 12 characters'),
  MQTT_CLIENT_ID: z.string().min(1).max(64).default('industrix-backend-ingest'),
  /**
   * Service account of the platform collector (reads PLATFORM devices). The backend provisions it on the broker
   * and the collector downloads its configuration with it over HTTP Basic.
   */
  COLLECTOR_USERNAME: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/, 'COLLECTOR_USERNAME may only contain letters, digits, ".", "_" and "-"').default('industrix-collector'),
  COLLECTOR_PASSWORD: z.string().min(24, 'COLLECTOR_PASSWORD must be at least 24 characters'),
  /** Disables the MQTT subscriber (provisioning still works). Used by some tests. */
  MQTT_INGESTION_ENABLED: bool.default(true),
  DEVICE_OFFLINE_TIMEOUT_SECONDS: z.coerce.number().int().min(10).max(86_400).default(30),
  /** Deadline for a device's agent to finish a connection test (it must also accept it in this time). */
  CONNECTION_TEST_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(300).default(45),
  HEALTH_SWEEP_INTERVAL_MS: z.coerce.number().int().min(500).max(60_000).default(5000),
  TELEMETRY_MAX_AGE_SECONDS: z.coerce.number().int().min(60).default(604_800),
  TELEMETRY_MAX_FUTURE_SKEW_SECONDS: z.coerce.number().int().min(0).max(3600).default(300),
  REALTIME_FLUSH_INTERVAL_MS: z.coerce.number().int().min(100).max(10_000).default(1000),
});

export type Env = z.infer<typeof envSchema>;

export interface AppConfig {
  env: Env['NODE_ENV'];
  logLevel: Env['LOG_LEVEL'];
  port: number;
  database: { url: string; poolSize: number };
  http: { corsOrigins: string[]; trustProxyHops: number; swaggerEnabled: boolean };
  auth: { accessSecret: string; accessTtlSeconds: number; refreshTtlDays: number; cookieSecure: boolean };
  mqtt: { url: string; username: string; password: string; clientId: string; ingestionEnabled: boolean };
  collector: { username: string; password: string };
  health: { defaultOfflineTimeoutSeconds: number; sweepIntervalMs: number; connectionTestTimeoutSeconds: number };
  telemetry: { maxAgeSeconds: number; maxFutureSkewSeconds: number };
  realtime: { flushIntervalMs: number };
}

export class ConfigValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
  }
}

/** Parses and validates the environment. Fails fast with every problem listed; never prints values. */
export function buildConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new ConfigValidationError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  const e = parsed.data;
  const problems: string[] = [];
  if (e.NODE_ENV === 'production' && e.JWT_ACCESS_SECRET.startsWith('change-me')) {
    problems.push('JWT_ACCESS_SECRET: replace the example value in production');
  }
  if (e.NODE_ENV === 'production' && e.COLLECTOR_PASSWORD.startsWith('change-me')) {
    problems.push('COLLECTOR_PASSWORD: replace the example value in production');
  }
  if (e.COLLECTOR_USERNAME === e.MQTT_SERVICE_USERNAME) {
    problems.push('COLLECTOR_USERNAME: must differ from MQTT_SERVICE_USERNAME (the collector has its own, restricted broker account)');
  }
  if (problems.length > 0) throw new ConfigValidationError(problems);
  return {
    env: e.NODE_ENV,
    logLevel: e.LOG_LEVEL,
    port: e.PORT,
    database: { url: e.DATABASE_URL, poolSize: e.DATABASE_POOL_SIZE },
    http: { corsOrigins: e.CORS_ORIGINS, trustProxyHops: e.TRUST_PROXY_HOPS, swaggerEnabled: e.SWAGGER_ENABLED },
    auth: {
      accessSecret: e.JWT_ACCESS_SECRET,
      accessTtlSeconds: e.JWT_ACCESS_TTL_SECONDS,
      refreshTtlDays: e.REFRESH_TOKEN_TTL_DAYS,
      cookieSecure: e.COOKIE_SECURE,
    },
    mqtt: {
      url: e.MQTT_URL,
      username: e.MQTT_SERVICE_USERNAME,
      password: e.MQTT_SERVICE_PASSWORD,
      clientId: e.MQTT_CLIENT_ID,
      ingestionEnabled: e.MQTT_INGESTION_ENABLED,
    },
    collector: { username: e.COLLECTOR_USERNAME, password: e.COLLECTOR_PASSWORD },
    health: {
      defaultOfflineTimeoutSeconds: e.DEVICE_OFFLINE_TIMEOUT_SECONDS,
      sweepIntervalMs: e.HEALTH_SWEEP_INTERVAL_MS,
      connectionTestTimeoutSeconds: e.CONNECTION_TEST_TIMEOUT_SECONDS,
    },
    telemetry: { maxAgeSeconds: e.TELEMETRY_MAX_AGE_SECONDS, maxFutureSkewSeconds: e.TELEMETRY_MAX_FUTURE_SKEW_SECONDS },
    realtime: { flushIntervalMs: e.REALTIME_FLUSH_INTERVAL_MS },
  };
}
