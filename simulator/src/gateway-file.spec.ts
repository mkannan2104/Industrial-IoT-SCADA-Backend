import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readGatewayFile, writeGatewayFile, type GatewayFile } from './gateway-file.js';

const dir = mkdtempSync(join(tmpdir(), 'industrix-sim-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const sample: GatewayFile = {
  plantCode: 'PLANT-A',
  gatewayCode: 'GW-001',
  username: 'GW-001',
  password: 'secret-value',
  issuedAt: '2026-12-10T08:00:00.000Z',
  devices: [{ code: 'EM-001', tags: ['voltage'] }],
};

describe('gateway file', () => {
  it('round-trips and is readable by the owner only', () => {
    const path = join(dir, 'nested', 'gateway.json');
    writeGatewayFile(sample, path);
    expect(readGatewayFile(path)).toEqual(sample);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('explains how to create a missing file and rejects invalid content', () => {
    expect(() => readGatewayFile(join(dir, 'missing.json'))).toThrow(/demo:setup/);
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify({ ...sample, plantCode: 'bad code' }));
    expect(() => readGatewayFile(bad)).toThrow(/Invalid gateway file/);
  });
});
