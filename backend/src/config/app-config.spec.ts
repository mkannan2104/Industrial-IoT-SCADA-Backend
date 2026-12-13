import { describe, expect, it } from 'vitest';
import { captureError } from '../../test/support/doubles.js';
import { buildConfig, ConfigValidationError } from './app-config.js';

const base = {
  CORS_ORIGINS: 'http://console.test',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  JWT_ACCESS_SECRET: 'x'.repeat(40),
  MQTT_URL: 'mqtt://localhost:1883',
  MQTT_SERVICE_USERNAME: 'svc',
  MQTT_SERVICE_PASSWORD: 'a-long-enough-password',
  COLLECTOR_PASSWORD: 'collector-password-long-enough-0123',
};

describe('buildConfig', () => {
  it('applies defaults and parses lists and booleans', () => {
    const c = buildConfig({ ...base, CORS_ORIGINS: 'http://a.test, http://b.test', COOKIE_SECURE: 'true' });
    expect(c.http.corsOrigins).toEqual(['http://a.test', 'http://b.test']);
    expect(c.auth.cookieSecure).toBe(true);
    expect(c.health.defaultOfflineTimeoutSeconds).toBe(30);
    expect(c.port).toBe(4000);
  });

  it('lists every invalid variable without echoing values', () => {
    const err = captureError(() => buildConfig({ ...base, JWT_ACCESS_SECRET: 'short-secret', MQTT_URL: 'http://nope', PORT: '99999' }));
    expect(err).toBeInstanceOf(ConfigValidationError);
    const issues = err instanceof ConfigValidationError ? err.issues.join('\n') : '';
    expect(issues).toContain('JWT_ACCESS_SECRET');
    expect(issues).toContain('MQTT_URL');
    expect(issues).toContain('PORT');
    expect(issues).not.toContain('short-secret');
  });

  it('requires a strong collector password and a collector account of its own', () => {
    const { COLLECTOR_PASSWORD: _omit, ...withoutCollector } = base;
    const missing = captureError(() => buildConfig(withoutCollector));
    expect(missing instanceof ConfigValidationError ? missing.issues.join('\n') : '').toContain('COLLECTOR_PASSWORD');
    const short = captureError(() => buildConfig({ ...base, COLLECTOR_PASSWORD: 'too-short-secret' }));
    const shortIssues = short instanceof ConfigValidationError ? short.issues.join('\n') : '';
    expect(shortIssues).toContain('COLLECTOR_PASSWORD');
    expect(shortIssues).not.toContain('too-short-secret');
    expect(() => buildConfig({ ...base, COLLECTOR_USERNAME: 'svc' })).toThrow(/must differ from MQTT_SERVICE_USERNAME/);
    expect(buildConfig(base).collector.username).toBe('industrix-collector');
  });

  it('requires explicit CORS origins', () => {
    const { CORS_ORIGINS: _omit, ...withoutCors } = base;
    expect(() => buildConfig(withoutCors)).toThrow(ConfigValidationError);
  });

  it('refuses the example secret in production', () => {
    expect(() => buildConfig({ ...base, NODE_ENV: 'production', JWT_ACCESS_SECRET: `change-me-${'x'.repeat(30)}` })).toThrow(ConfigValidationError);
  });
});
