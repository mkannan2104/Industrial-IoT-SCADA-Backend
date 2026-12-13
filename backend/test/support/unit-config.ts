import { buildConfig, type AppConfig } from '../../src/config/app-config.js';

/** Config for unit tests: no infrastructure is contacted. */
export function unitConfig(overrides: Record<string, string> = {}): AppConfig {
  return buildConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/none',
    JWT_ACCESS_SECRET: 'unit-test-secret-unit-test-secret-0123',
    MQTT_URL: 'mqtt://127.0.0.1:1',
    MQTT_SERVICE_USERNAME: 'svc',
    MQTT_SERVICE_PASSWORD: 'unit-test-mqtt-password',
    COLLECTOR_PASSWORD: 'unit-test-collector-password-0123',
    REALTIME_FLUSH_INTERVAL_MS: '1000',
    CORS_ORIGINS: 'http://console.test',
    ...overrides,
  });
}
