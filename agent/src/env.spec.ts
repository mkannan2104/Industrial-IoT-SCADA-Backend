import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EnvError, loadDotEnv, parseAgentConfig } from './env.js';

const valid = {
  INDUSTRIX_API_URL: 'http://localhost:4000/',
  INDUSTRIX_MQTT_URL: 'mqtt://localhost:1883',
  INDUSTRIX_DEVICE_CODE: 'EM-001',
  INDUSTRIX_DEVICE_SECRET: 's3cret-value',
};

describe('parseAgentConfig', () => {
  it('accepts the minimal environment and applies defaults', () => {
    expect(parseAgentConfig(valid)).toEqual({
      apiUrl: 'http://localhost:4000',
      mqttUrl: 'mqtt://localhost:1883',
      deviceCode: 'EM-001',
      deviceSecret: 's3cret-value',
      heartbeatSeconds: 30,
      logLevel: 'info',
      opcUaPassword: undefined,
    });
  });

  it('reads the optional settings', () => {
    const c = parseAgentConfig({ ...valid, INDUSTRIX_HEARTBEAT_SECONDS: '10', INDUSTRIX_LOG_LEVEL: 'debug', INDUSTRIX_OPCUA_PASSWORD: 'pw' });
    expect(c).toMatchObject({ heartbeatSeconds: 10, logLevel: 'debug', opcUaPassword: 'pw' });
  });

  it('treats empty variables (Compose ${VAR:-}) as unset', () => {
    expect(parseAgentConfig({ ...valid, INDUSTRIX_HEARTBEAT_SECONDS: '', INDUSTRIX_OPCUA_PASSWORD: '' }).heartbeatSeconds).toBe(30);
  });

  it('lists every problem', () => {
    const broken = { INDUSTRIX_API_URL: 'localhost', INDUSTRIX_MQTT_URL: 'http://x', INDUSTRIX_DEVICE_CODE: 'bad code', INDUSTRIX_DEVICE_SECRET: '', INDUSTRIX_HEARTBEAT_SECONDS: '1' };
    expect(() => parseAgentConfig(broken)).toThrow(EnvError);
    for (const name of ['INDUSTRIX_API_URL', 'INDUSTRIX_MQTT_URL', 'INDUSTRIX_DEVICE_CODE', 'INDUSTRIX_DEVICE_SECRET', 'INDUSTRIX_HEARTBEAT_SECONDS']) {
      expect(() => parseAgentConfig(broken)).toThrow(name);
    }
  });

  it('never echoes the secret in an error', () => {
    expect(() => parseAgentConfig({ ...valid, INDUSTRIX_API_URL: 'nope' })).not.toThrow('s3cret-value');
  });
});

describe('loadDotEnv', () => {
  it('loads INDUSTRIX_* keys without overriding existing variables and ignores the rest', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-env-'));
    writeFileSync(join(dir, '.env'), 'INDUSTRIX_DEVICE_CODE=FROM-FILE\nINDUSTRIX_LOG_LEVEL=warn\nPOSTGRES_PASSWORD=nope\n');
    const env: NodeJS.ProcessEnv = { INDUSTRIX_DEVICE_CODE: 'FROM-ENV' };
    expect(loadDotEnv([dir, join(dir, 'missing')], env)).toEqual([join(dir, '.env')]);
    expect(env).toEqual({ INDUSTRIX_DEVICE_CODE: 'FROM-ENV', INDUSTRIX_LOG_LEVEL: 'warn' });
  });
});
