import { AgentError } from '../errors.js';

/**
 * Modbus framing and PDU codecs. READ ONLY by construction: the only function codes this module can build are
 * 1 (read coils), 2 (read discrete inputs), 3 (read holding registers) and 4 (read input registers).
 */

export type ReadFunctionCode = 1 | 2 | 3 | 4;
export const READ_FUNCTION_CODES: readonly ReadFunctionCode[] = [1, 2, 3, 4];

export const MAX_REGISTERS_PER_READ = 125;
export const MAX_BITS_PER_READ = 2000;

export function isReadFunctionCode(value: number): value is ReadFunctionCode {
  return READ_FUNCTION_CODES.some((fc) => fc === value);
}

export function isBitFunction(fc: ReadFunctionCode): boolean {
  return fc === 1 || fc === 2;
}

export function maxQuantity(fc: ReadFunctionCode): number {
  return isBitFunction(fc) ? MAX_BITS_PER_READ : MAX_REGISTERS_PER_READ;
}

export interface ReadRequest {
  functionCode: ReadFunctionCode;
  /** 0-based protocol address of the first register or bit. */
  address: number;
  quantity: number;
}

export type ReadResult = { kind: 'bits'; bits: boolean[] } | { kind: 'registers'; registers: number[] };

export type Framing = 'tcp' | 'rtu';

/** CRC-16/MODBUS (poly 0xA001 reflected, init 0xFFFF). The frame is transmitted low byte first. */
export function crc16(data: Uint8Array): number {
  let crc = 0xffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    }
  }
  return crc;
}

/** Request PDU: function code, address, quantity. Throws for anything but a valid read. */
export function buildReadPdu(req: ReadRequest): Buffer {
  const { functionCode: fc, address, quantity } = req;
  if (!isReadFunctionCode(fc)) throw new RangeError(`Function code ${String(fc)} is not a read function`);
  if (!Number.isInteger(address) || address < 0 || address > 0xffff) throw new RangeError(`Address ${address} out of range`);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxQuantity(fc)) {
    throw new RangeError(`Quantity ${quantity} out of range for function code ${fc}`);
  }
  if (address + quantity - 1 > 0xffff) throw new RangeError('Read beyond address 65535');
  const pdu = Buffer.alloc(5);
  pdu.writeUInt8(fc, 0);
  pdu.writeUInt16BE(address, 1);
  pdu.writeUInt16BE(quantity, 3);
  return pdu;
}

/** Modbus RTU ADU: unit, PDU, CRC (low byte first). */
export function buildRtuFrame(unitId: number, pdu: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from([unitId]), pdu]);
  const frame = Buffer.alloc(body.length + 2);
  body.copy(frame);
  frame.writeUInt16LE(crc16(body), body.length);
  return frame;
}

/** Modbus TCP ADU: MBAP header (transaction, protocol 0, length, unit) + PDU. */
export function buildTcpFrame(transactionId: number, unitId: number, pdu: Buffer): Buffer {
  const frame = Buffer.alloc(7 + pdu.length);
  frame.writeUInt16BE(transactionId & 0xffff, 0);
  frame.writeUInt16BE(0, 2);
  frame.writeUInt16BE(pdu.length + 1, 4);
  frame.writeUInt8(unitId, 6);
  pdu.copy(frame, 7);
  return frame;
}

/**
 * Length of the complete frame at the start of `buffer`, or undefined while more bytes are needed.
 * Throws when the bytes cannot be the start of a response.
 */
export function responseFrameLength(framing: Framing, buffer: Buffer): number | undefined {
  if (framing === 'tcp') {
    if (buffer.length < 6) return undefined;
    const length = buffer.readUInt16BE(4);
    if (length < 2 || length > 254) throw new AgentError('MODBUS_INVALID_RESPONSE', `Invalid MBAP length ${length}`);
    return 6 + length;
  }
  if (buffer.length < 2) return undefined;
  const fc = buffer.readUInt8(1);
  if (fc & 0x80) return 5;
  if (!isReadFunctionCode(fc)) throw new AgentError('MODBUS_INVALID_RESPONSE', `Unexpected function code ${fc} in response`);
  if (buffer.length < 3) return undefined;
  return 3 + buffer.readUInt8(2) + 2;
}

export const MODBUS_EXCEPTION_NAMES: Record<number, string> = {
  1: 'Illegal function',
  2: 'Illegal data address',
  3: 'Illegal data value',
  4: 'Server device failure',
  5: 'Acknowledge',
  6: 'Server device busy',
  8: 'Memory parity error',
  10: 'Gateway path unavailable',
  11: 'Gateway target device failed to respond',
};

export interface ParsedResponse {
  unitId: number;
  transactionId?: number;
  pdu: Buffer;
}

/** Validates the envelope (CRC for RTU, MBAP for TCP) and returns the unit and PDU. */
export function parseAdu(framing: Framing, adu: Buffer): ParsedResponse {
  if (framing === 'rtu') {
    if (adu.length < 5) throw new AgentError('MODBUS_INVALID_RESPONSE', `RTU frame too short (${adu.length} bytes)`);
    const body = adu.subarray(0, adu.length - 2);
    const received = adu.readUInt16LE(adu.length - 2);
    const expected = crc16(body);
    if (received !== expected) {
      throw new AgentError('RS485_CRC_ERROR', `CRC mismatch (received 0x${hex16(received)}, expected 0x${hex16(expected)})`);
    }
    return { unitId: body.readUInt8(0), pdu: body.subarray(1) };
  }
  if (adu.length < 9) throw new AgentError('MODBUS_INVALID_RESPONSE', `MBAP frame too short (${adu.length} bytes)`);
  const protocolId = adu.readUInt16BE(2);
  if (protocolId !== 0) throw new AgentError('MODBUS_INVALID_RESPONSE', `Unexpected MBAP protocol id ${protocolId}`);
  const length = adu.readUInt16BE(4);
  if (adu.length !== 6 + length) throw new AgentError('MODBUS_INVALID_RESPONSE', 'MBAP length does not match the frame');
  return { unitId: adu.readUInt8(6), transactionId: adu.readUInt16BE(0), pdu: adu.subarray(7) };
}

function hex16(n: number): string {
  return n.toString(16).padStart(4, '0');
}

/** Decodes a read response PDU for `req`. Throws MODBUS_EXCEPTION for exception replies. */
export function parseReadPdu(req: ReadRequest, pdu: Buffer): ReadResult {
  if (pdu.length < 2) throw new AgentError('MODBUS_INVALID_RESPONSE', 'Response PDU too short');
  const fc = pdu.readUInt8(0);
  if (fc === (req.functionCode | 0x80)) {
    const code = pdu.readUInt8(1);
    throw new AgentError('MODBUS_EXCEPTION', `Modbus exception ${code}: ${MODBUS_EXCEPTION_NAMES[code] ?? 'unknown'} (function ${req.functionCode})`);
  }
  if (fc !== req.functionCode) {
    throw new AgentError('MODBUS_INVALID_RESPONSE', `Response function code ${fc} does not match request ${req.functionCode}`);
  }
  const byteCount = pdu.readUInt8(1);
  const data = pdu.subarray(2);
  if (data.length !== byteCount) throw new AgentError('MODBUS_INVALID_RESPONSE', 'Byte count does not match the data length');
  if (isBitFunction(req.functionCode)) {
    const expected = Math.ceil(req.quantity / 8);
    if (byteCount !== expected) throw new AgentError('MODBUS_INVALID_RESPONSE', `Expected ${expected} data bytes, received ${byteCount}`);
    return { kind: 'bits', bits: unpackBits(data, req.quantity) };
  }
  if (byteCount !== req.quantity * 2) {
    throw new AgentError('MODBUS_INVALID_RESPONSE', `Expected ${req.quantity * 2} data bytes, received ${byteCount}`);
  }
  const registers: number[] = [];
  for (let i = 0; i < req.quantity; i += 1) registers.push(data.readUInt16BE(i * 2));
  return { kind: 'registers', registers };
}

/** Coil/discrete bits are packed LSB first, eight per byte. */
export function unpackBits(data: Uint8Array, quantity: number): boolean[] {
  const bits: boolean[] = [];
  for (let i = 0; i < quantity; i += 1) {
    const byte = data[Math.floor(i / 8)] ?? 0;
    bits.push(((byte >> (i % 8)) & 1) === 1);
  }
  return bits;
}
