import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'testing' ? [] : sourceFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? [path] : [];
  });
}

/** The agent is monitoring-only. These patterns would indicate a write path creeping in. */
const FORBIDDEN: [string, RegExp][] = [
  ['Modbus write function names', /write(Single|Multiple)(Coil|Register)s?|writeCoil|writeRegister|maskWrite|readWriteMultiple/i],
  ['Modbus write function code constants', /\b(?:FC|functionCode\s*[:=]\s*)(?:0?5|0?6|15|16|22|23)\b/],
  ['OPC UA write / method call services', /session\.(write|call|callMethod|writeSingleNode|setMonitoringMode|deleteNodes|addNodes|historyUpdate)\b|\.writeSingleNode|\bWriteValue\b|CallMethodRequest|WriteRequest/],
];

describe('read-only guarantee (static)', () => {
  const files = sourceFiles(resolve(import.meta.dirname));

  it('scans the production sources', () => {
    expect(files.length).toBeGreaterThan(15);
  });

  it.each(FORBIDDEN)('no %s anywhere in the production sources', (_name, pattern) => {
    const hits = files.filter((f) => pattern.test(readFileSync(f, 'utf8'))).map((f) => f.replace(`${import.meta.dirname}/`, ''));
    expect(hits).toEqual([]);
  });

  it('the OPC UA session interface exposes read and close only', () => {
    const types = readFileSync(join(import.meta.dirname, 'opcua/types.ts'), 'utf8');
    const methods = [...types.matchAll(/^\s{2}(\w+)\(/gm)].map((m) => m[1]);
    expect(methods.sort((a, b) => String(a).localeCompare(String(b)))).toEqual(['close', 'connect', 'read']);
  });
});
