import { describe, expect, it } from 'vitest';
import { decodeValue, formatNumber, shortestFloat32 } from './values.js';

const regs = (...registers: number[]) => ({ kind: 'registers' as const, registers });
const base = { wordOrder: 'big' as const, scale: 1, offset: 0 };

describe('decodeValue', () => {
  it('decodes 16-bit integers', () => {
    expect(decodeValue(regs(0xffff), { ...base, format: 'uint16' }).value).toBe(65_535);
    expect(decodeValue(regs(0xffff), { ...base, format: 'int16' }).value).toBe(-1);
    expect(decodeValue(regs(0x8000), { ...base, format: 'int16' }).value).toBe(-32_768);
  });

  it('decodes 32-bit integers with both word orders', () => {
    // 0x00012345 = 74565
    expect(decodeValue(regs(0x0001, 0x2345), { ...base, format: 'uint32' }).value).toBe(74_565);
    expect(decodeValue(regs(0x2345, 0x0001), { ...base, format: 'uint32', wordOrder: 'little' }).value).toBe(74_565);
    expect(decodeValue(regs(0xffff, 0xfffe), { ...base, format: 'int32' }).value).toBe(-2);
    expect(decodeValue(regs(0xfffe, 0xffff), { ...base, format: 'int32', wordOrder: 'little' }).value).toBe(-2);
    expect(decodeValue(regs(0xffff, 0xffff), { ...base, format: 'uint32' }).value).toBe(4_294_967_295);
  });

  it('decodes float32 with both word orders (230.5 = 0x43668000)', () => {
    expect(decodeValue(regs(0x4366, 0x8000), { ...base, format: 'float32' }).value).toBe(230.5);
    expect(decodeValue(regs(0x8000, 0x4366), { ...base, format: 'float32', wordOrder: 'little' }).value).toBe(230.5);
    expect(decodeValue(regs(0xc366, 0x8000), { ...base, format: 'float32' }).value).toBe(-230.5);
  });

  it('rejects NaN and Infinity', () => {
    expect(() => decodeValue(regs(0x7fc0, 0x0000), { ...base, format: 'float32' })).toThrowError(expect.objectContaining({ code: 'MODBUS_INVALID_RESPONSE' }));
    expect(() => decodeValue(regs(0x7f80, 0x0000), { ...base, format: 'float32' })).toThrow(/Infinity/);
  });

  it('applies value = raw * scale + offset and reports the raw value', () => {
    const d = decodeValue(regs(2312), { ...base, format: 'uint16', scale: 0.1, offset: 0 });
    expect(formatNumber(Number(d.value))).toBe('231.2');
    expect(d.raw).toBe(2312);
    expect(decodeValue(regs(1000), { ...base, format: 'uint16', scale: 0.5, offset: -40 }).value).toBe(460);
  });

  it('extracts a bit of a register', () => {
    expect(decodeValue(regs(0b0000_0100_0000_0001), { ...base, format: 'bool', bit: 0 }).value).toBe(true);
    expect(decodeValue(regs(0b0000_0100_0000_0001), { ...base, format: 'bool', bit: 10 }).value).toBe(true);
    expect(decodeValue(regs(0b0000_0100_0000_0001), { ...base, format: 'bool', bit: 5 }).value).toBe(false);
    expect(decodeValue(regs(0x8000), { ...base, format: 'bool', bit: 15 }).value).toBe(true);
  });

  it('decodes a coil / discrete input bit without scaling', () => {
    expect(decodeValue({ kind: 'bits', bits: [true] }, { ...base, format: 'bool', scale: 1, offset: 0 })).toEqual({ raw: 1, value: true });
    expect(decodeValue({ kind: 'bits', bits: [false] }, { ...base, format: 'bool' }).value).toBe(false);
  });

  it('needs enough registers for the format', () => {
    expect(() => decodeValue(regs(1), { ...base, format: 'float32' })).toThrowError(expect.objectContaining({ code: 'MODBUS_INVALID_RESPONSE' }));
  });
});

describe('float noise', () => {
  it('returns clean engineering values', () => {
    expect(decodeValue(regs(2312), { ...base, format: 'uint16', scale: 0.1 }).value).toBe(231.2);
    expect(decodeValue(regs(0x3dcc, 0xcccd), { ...base, format: 'float32' }).raw).toBe(0.1);
    expect(shortestFloat32(Math.fround(12_345.678))).toBe(12_345.678);
    expect(decodeValue(regs(0xffff, 0xffff), { ...base, format: 'uint32' }).value).toBe(4_294_967_295);
  });
});

describe('formatNumber', () => {
  it('removes floating point noise', () => {
    expect(formatNumber(231.20000000000002)).toBe('231.2');
    expect(formatNumber(-0.30000000000000004)).toBe('-0.3');
    expect(formatNumber(42)).toBe('42');
  });
});
