import { describe, expect, it } from 'vitest';
import { createDeviceSchema } from './devices.js';
import { parseProtocolConfig } from './protocols.js';
import { describeTagSource, modbusFunctionCode, parseTagSource, sameSourceFamily, tagSourceRequired } from './tag-sources.js';

const issues = (r: ReturnType<typeof parseTagSource>) => (r.success ? [] : r.issues.map((i) => `${i.path}: ${i.message}`));

describe('Modbus tag source', () => {
  it('applies defaults by register type', () => {
    expect(parseTagSource('MODBUS_TCP', 'FLOAT', { registerType: 'holding', address: 100 })).toEqual({
      success: true,
      data: { registerType: 'holding', address: 100, format: 'uint16', wordOrder: 'big', scale: 1, offset: 0 },
    });
    expect(parseTagSource('MODBUS_RTU', 'BOOLEAN', { registerType: 'coil', address: '7' })).toMatchObject({ success: true, data: { format: 'bool', address: 7 } });
  });

  it('reports missing fields by name', () => {
    expect(issues(parseTagSource('MODBUS_TCP', 'FLOAT', {}))).toEqual(['registerType: Register type is required', 'address: Address is required']);
    expect(issues(parseTagSource('MODBUS_TCP', 'FLOAT', { registerType: 'holding', address: '' }))).toEqual(['address: Address is required']);
  });

  it('checks the format against the register type and the tag data type', () => {
    expect(issues(parseTagSource('MODBUS_TCP', 'FLOAT', { registerType: 'coil', address: 1, format: 'float32' }))).toContain('format: Coils hold a single bit: use format bool');
    expect(issues(parseTagSource('MODBUS_TCP', 'BOOLEAN', { registerType: 'holding', address: 1, format: 'bool' }))).toEqual([
      'bit: Select the bit (0–15) of the register that holds the value',
    ]);
    expect(parseTagSource('MODBUS_TCP', 'BOOLEAN', { registerType: 'holding', address: 1, format: 'bool', bit: 3 }).success).toBe(true);
    expect(issues(parseTagSource('MODBUS_TCP', 'BOOLEAN', { registerType: 'holding', address: 1 }))).toEqual([
      'format: Boolean tags need a coil, a discrete input or a register bit (format bool)',
    ]);
    expect(issues(parseTagSource('MODBUS_TCP', 'INTEGER', { registerType: 'input', address: 1, format: 'float32' }))).toEqual(['format: float32 values need a float tag']);
    expect(issues(parseTagSource('MODBUS_TCP', 'INTEGER', { registerType: 'input', address: 1, scale: 0.1 }))).toEqual([
      'scale: Fractional scale or offset produces decimals: use a float tag',
    ]);
  });

  it('rejects 32-bit values past the last register, zero scale and unknown keys', () => {
    expect(issues(parseTagSource('MODBUS_TCP', 'FLOAT', { registerType: 'holding', address: 65_535, format: 'float32' }))).toEqual([
      'address: A float32 value needs registers 65535–65536, beyond 65535',
    ]);
    expect(issues(parseTagSource('MODBUS_TCP', 'FLOAT', { registerType: 'holding', address: 1, scale: 0 }))).toEqual(['scale: Scale must not be 0']);
    expect(issues(parseTagSource('MODBUS_TCP', 'FLOAT', { registerType: 'holding', address: 1, nodeId: 'x' }))).toEqual([
      ': Unknown source setting(s) for MODBUS_TCP: nodeId',
    ]);
  });

  it('describes a source in one line', () => {
    const r = parseTagSource('MODBUS_TCP', 'FLOAT', { registerType: 'holding', address: 100, format: 'float32', wordOrder: 'little', scale: 0.1, offset: -5 });
    expect(r.success && describeTagSource('MODBUS_TCP', r.data)).toBe('Holding register 100 · float32 (little word order) · × 0.1 · − 5');
    expect(describeTagSource('MODBUS_RTU', null)).toBe('Not mapped');
    expect(modbusFunctionCode('discrete')).toBe(2);
  });
});

describe('OPC UA and MQTT tag sources', () => {
  it('validates node IDs', () => {
    expect(parseTagSource('OPC_UA', 'FLOAT', { nodeId: 'ns=2;s=Line1.Temperature' }).success).toBe(true);
    expect(parseTagSource('OPC_UA', 'FLOAT', { nodeId: 'i=2259' }).success).toBe(true);
    expect(issues(parseTagSource('OPC_UA', 'FLOAT', {}))).toEqual(['nodeId: Node ID is required']);
    expect(issues(parseTagSource('OPC_UA', 'FLOAT', { nodeId: 'Line1.Temperature' }))).toEqual([
      'nodeId: Enter a node ID such as ns=2;s=Line1.Temperature or ns=3;i=1001',
    ]);
  });

  it('makes the MQTT field optional', () => {
    expect(parseTagSource('MQTT', 'FLOAT', {})).toEqual({ success: true, data: {} });
    expect(parseTagSource('MQTT', 'FLOAT', { field: 'values.temp' }).success).toBe(true);
    expect(tagSourceRequired('MQTT')).toBe(false);
    expect(tagSourceRequired('OPC_UA')).toBe(true);
    expect(sameSourceFamily('MODBUS_TCP', 'MODBUS_RTU')).toBe(true);
    expect(sameSourceFamily('MODBUS_TCP', 'OPC_UA')).toBe(false);
  });
});

function msg(p: Parameters<typeof parseProtocolConfig>[0]): string[] {
  const r = parseProtocolConfig(p, {});
  return r.success ? [] : r.issues.map((i) => i.message);
}

describe('required-field messages', () => {
  it('names the missing protocol setting', () => {
    expect(msg('MODBUS_TCP')).toEqual(['Host is required']);
    expect(msg('MODBUS_RTU')).toEqual(['Serial port is required']);
    expect(msg('OPC_UA')).toEqual(['Endpoint URL is required']);
  });

  it('uses a readable fallback for other missing fields', () => {
    const r = createDeviceSchema.safeParse({});
    expect(r.success).toBe(false);
    expect(r.error?.issues.every((i) => i.message === 'This field is required' || i.message === 'Select a plant')).toBe(true);
  });
});

describe('Ethernet tag sources', () => {
  it('maps Ethernet tags to registers like Modbus TCP and requires a source', () => {
    expect(tagSourceRequired('ETHERNET')).toBe(true);
    expect(parseTagSource('ETHERNET', 'FLOAT', { registerType: 'holding', address: 100, format: 'float32' }).success).toBe(true);
    expect(parseTagSource('ETHERNET', 'FLOAT', {}).success).toBe(false);
    expect(sameSourceFamily('ETHERNET', 'MODBUS_TCP')).toBe(true);
  });
});
