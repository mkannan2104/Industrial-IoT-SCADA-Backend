import { describe, expect, it } from 'vitest';
import { AgentError } from '../errors.js';
import { READ_FUNCTION_CODES, buildReadPdu, buildRtuFrame, buildTcpFrame, crc16, isReadFunctionCode, parseAdu, parseReadPdu, responseFrameLength, unpackBits } from './codec.js';
import { rtuReply } from '../testing/fake-modbus-server.js';

const hex = (b: Buffer) => b.toString('hex');

describe('crc16', () => {
  it('matches known Modbus vectors', () => {
    expect(crc16(Buffer.from('010300000001', 'hex'))).toBe(0x0a84);
    expect(crc16(Buffer.from('010300000002', 'hex'))).toBe(0x0bc4);
    expect(crc16(Buffer.from('1103006B0003', 'hex'))).toBe(0x8776);
    expect(crc16(Buffer.alloc(0))).toBe(0xffff);
  });

  it('is transmitted low byte first (01 03 00 00 00 01 -> 84 0A)', () => {
    const frame = buildRtuFrame(1, buildReadPdu({ functionCode: 3, address: 0, quantity: 1 }));
    expect(hex(frame)).toBe('010300000001840a');
  });
});

describe('request builder is read-only', () => {
  it('emits only function codes 1 to 4 and refuses every other code', () => {
    const codes = Array.from({ length: 256 }, (_, fc) => fc);
    const refused = codes.filter((fc) => !isReadFunctionCode(fc));
    expect(refused).toHaveLength(252);
    for (const fc of refused) {
      // @ts-expect-error probing the runtime guard with arbitrary function codes
      expect(() => buildReadPdu({ functionCode: fc, address: 0, quantity: 1 })).toThrow(RangeError);
    }
    const emitted = READ_FUNCTION_CODES.map((fc) => buildReadPdu({ functionCode: fc, address: 0, quantity: 1 }).readUInt8(0));
    expect(emitted).toEqual([1, 2, 3, 4]);
    expect([0, 5, 6, 15, 16, 22, 23].some(isReadFunctionCode)).toBe(false);
  });

  it('every frame (RTU and TCP) carries a read function code', () => {
    for (const fc of [1, 2, 3, 4] as const) {
      const pdu = buildReadPdu({ functionCode: fc, address: 10, quantity: 2 });
      expect(buildRtuFrame(1, pdu).readUInt8(1)).toBe(fc);
      expect(buildTcpFrame(1, 1, pdu).readUInt8(7)).toBe(fc);
    }
  });

  it('enforces the quantity limits (125 registers, 2000 bits) and the address space', () => {
    expect(() => buildReadPdu({ functionCode: 3, address: 0, quantity: 125 })).not.toThrow();
    expect(() => buildReadPdu({ functionCode: 3, address: 0, quantity: 126 })).toThrow(RangeError);
    expect(() => buildReadPdu({ functionCode: 1, address: 0, quantity: 2000 })).not.toThrow();
    expect(() => buildReadPdu({ functionCode: 2, address: 0, quantity: 2001 })).toThrow(RangeError);
    expect(() => buildReadPdu({ functionCode: 3, address: 65_535, quantity: 2 })).toThrow(RangeError);
    expect(() => buildReadPdu({ functionCode: 3, address: 0, quantity: 0 })).toThrow(RangeError);
  });
});

describe('framing', () => {
  it('builds an MBAP header (transaction, protocol 0, length, unit)', () => {
    const frame = buildTcpFrame(0x0102, 7, buildReadPdu({ functionCode: 3, address: 0x006b, quantity: 3 }));
    expect(hex(frame)).toBe('0102000000060703006b0003');
  });

  it('computes expected response lengths incrementally', () => {
    expect(responseFrameLength('rtu', Buffer.from([1]))).toBeUndefined();
    expect(responseFrameLength('rtu', Buffer.from([1, 3]))).toBeUndefined();
    expect(responseFrameLength('rtu', Buffer.from([1, 3, 4]))).toBe(9);
    expect(responseFrameLength('rtu', Buffer.from([1, 0x83]))).toBe(5);
    expect(responseFrameLength('tcp', Buffer.alloc(5))).toBeUndefined();
    expect(responseFrameLength('tcp', Buffer.from('000100000007', 'hex'))).toBe(13);
    expect(() => responseFrameLength('rtu', Buffer.from([1, 0x10, 0]))).toThrow(AgentError);
    expect(() => responseFrameLength('tcp', Buffer.from('000100000000', 'hex'))).toThrow(AgentError);
  });

  it('validates the RTU CRC', () => {
    const good = rtuReply(1, [3, 2, 0x09, 0x08]);
    expect(parseAdu('rtu', good).unitId).toBe(1);
    const bad = Buffer.from(good);
    bad[bad.length - 1] = (bad[bad.length - 1] ?? 0) ^ 0xff;
    expect(() => parseAdu('rtu', bad)).toThrowError(expect.objectContaining({ code: 'RS485_CRC_ERROR' }));
  });

  it('rejects MBAP frames with a wrong protocol id or length', () => {
    expect(() => parseAdu('tcp', Buffer.from('0001000100050103020001', 'hex'))).toThrowError(expect.objectContaining({ code: 'MODBUS_INVALID_RESPONSE' }));
    expect(() => parseAdu('tcp', Buffer.from('00010000000901030200010000', 'hex'))).toThrowError(expect.objectContaining({ code: 'MODBUS_INVALID_RESPONSE' }));
  });
});

describe('response PDUs', () => {
  it('decodes FC03/FC04 registers', () => {
    const req = { functionCode: 3 as const, address: 0, quantity: 2 };
    expect(parseReadPdu(req, Buffer.from('03040908ffff', 'hex'))).toEqual({ kind: 'registers', registers: [0x0908, 0xffff] });
    expect(parseReadPdu({ ...req, functionCode: 4 }, Buffer.from('04040001ffff', 'hex'))).toEqual({ kind: 'registers', registers: [1, 0xffff] });
  });

  it('unpacks FC01/FC02 bits LSB first and trims padding', () => {
    expect(unpackBits(Buffer.from([0b00000101, 0b00000001]), 9)).toEqual([true, false, true, false, false, false, false, false, true]);
    const result = parseReadPdu({ functionCode: 1, address: 0, quantity: 10 }, Buffer.from('0102cd01', 'hex'));
    expect(result).toEqual({ kind: 'bits', bits: [true, false, true, true, false, false, true, true, true, false] });
    expect(parseReadPdu({ functionCode: 2, address: 0, quantity: 3 }, Buffer.from('020105', 'hex'))).toEqual({ kind: 'bits', bits: [true, false, true] });
  });

  it('reports exception responses', () => {
    expect(() => parseReadPdu({ functionCode: 3, address: 0, quantity: 1 }, Buffer.from('8302', 'hex'))).toThrowError(
      expect.objectContaining({ code: 'MODBUS_EXCEPTION', message: expect.stringContaining('Illegal data address') as unknown }),
    );
  });

  it('rejects mismatched function codes and byte counts', () => {
    const req = { functionCode: 3 as const, address: 0, quantity: 2 };
    expect(() => parseReadPdu(req, Buffer.from('040400010001', 'hex'))).toThrowError(expect.objectContaining({ code: 'MODBUS_INVALID_RESPONSE' }));
    expect(() => parseReadPdu(req, Buffer.from('03020001', 'hex'))).toThrowError(expect.objectContaining({ code: 'MODBUS_INVALID_RESPONSE' }));
    expect(() => parseReadPdu(req, Buffer.from('030400010002', 'hex')).kind).not.toThrow();
  });
});
