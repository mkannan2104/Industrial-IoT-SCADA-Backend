/**
 * Test infrastructure (docker-compose.test.yml): TimescaleDB on 55432 and Mosquitto on 18883.
 * Override with TEST_DATABASE_URL / TEST_MQTT_URL when running against other services.
 */
export const TEST_DB_ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://industrix:industrix-test@127.0.0.1:55432/postgres';
export const TEST_DB_NAME = 'industrix_test';
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? `postgresql://industrix:industrix-test@127.0.0.1:55432/${TEST_DB_NAME}?schema=public`;
export const TEST_MQTT_URL = process.env.TEST_MQTT_URL ?? 'mqtt://127.0.0.1:18883';
export const TEST_MQTT_SERVICE = { username: 'industrix-backend', password: 'industrix-test-mqtt' };
/** Provisioned on the broker by the backend itself (nothing to configure in docker-compose.test.yml). */
export const TEST_COLLECTOR = { username: 'industrix-collector-test', password: process.env.TEST_COLLECTOR_PASSWORD ?? 'collector-test-password-0123456789' };
export const TEST_JWT_SECRET = 'integration-test-secret-integration-test-secret';
export const TEST_ORIGIN = 'http://localhost:3000';
export const MOSQUITTO_TEST_CONTAINER = process.env.MOSQUITTO_TEST_CONTAINER ?? 'industrix-test-mosquitto-test-1';
