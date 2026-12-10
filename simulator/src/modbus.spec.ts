import { describe, expect, it } from 'vitest';
import {
  ModbusFrameError,
  buildRtuException,
  buildRtuRead,
  buildRtuReadResponse,
  buildTcpRead,
  buildTcpReadResponse,
  crc16,
  hex,
  parseRtuReadResponse,
  parseTcpReadResponse,
  serialFrameMs,
} from './modbus.js';

const kindOf = (fn: () => unknown) => {
  try {
    fn();
    return null;
  } catch (err) {
    return err instanceof ModbusFrameError ? err.kind : 'other';
  }
};

describe('Modbus RTU codec', () => {
  it('builds the reference read frame with CRC low byte first', () => {
    // Slave 1, FC03, address 0, 1 register: the CRC of 01 03 00 00 00 01 is 0x0A84.
    expect(crc16(Buffer.from([1, 3, 0, 0, 0, 1]))).toBe(0x0a84);
    expect(hex(buildRtuRead(1, 3, 0, 1))).toBe('01 03 00 00 00 01 84 0A');
  });

  it('round-trips a response and detects CRC, address and exception problems', () => {
    const ok = buildRtuReadResponse(7, 4, [2312, 15]);
    expect(parseRtuReadResponse(ok, 7, 4, 2)).toEqual([2312, 15]);

    const corrupted = Buffer.from(ok);
    corrupted.writeUInt8(corrupted[3]! ^ 0xff, 3);
    expect(kindOf(() => parseRtuReadResponse(corrupted, 7, 4, 2))).toBe('crc');
    expect(kindOf(() => parseRtuReadResponse(ok, 8, 4, 2))).toBe('wrong-slave');
    expect(kindOf(() => parseRtuReadResponse(ok, 7, 4, 1))).toBe('invalid');
    expect(kindOf(() => parseRtuReadResponse(buildRtuException(7, 4, 2), 7, 4, 2))).toBe('exception');
  });

  it('computes time on the wire from the line settings', () => {
    // 8N1 = 10 bits per character; 8E1 = 11.
    expect(serialFrameMs(8, { baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1 })).toBeCloseTo(8.33, 2);
    expect(serialFrameMs(8, { baudRate: 9600, dataBits: 8, parity: 'even', stopBits: 1 })).toBeCloseTo(9.17, 2);
  });
});

describe('Modbus TCP codec', () => {
  it('builds an MBAP request and validates the reply', () => {
    expect(hex(buildTcpRead(0x1234, 1, 3, 10, 2))).toBe('12 34 00 00 00 06 01 03 00 0A 00 02');
    const reply = buildTcpReadResponse(0x1234, 1, 3, [1, 2]);
    expect(parseTcpReadResponse(reply, 0x1234, 1, 3, 2)).toEqual([1, 2]);
    expect(kindOf(() => parseTcpReadResponse(reply, 0x9999, 1, 3, 2))).toBe('invalid');
    expect(kindOf(() => parseTcpReadResponse(reply, 0x1234, 2, 3, 2))).toBe('wrong-slave');
  });
});
