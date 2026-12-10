/**
 * Modbus frame codecs used by the connection test (read requests only: FC03 / FC04).
 * Pure functions so they can be unit-tested and shared by the real and the simulated field.
 */

export type ReadFunctionCode = 3 | 4;

export const MODBUS_EXCEPTIONS: Record<number, string> = {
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

export class ModbusFrameError extends Error {
  constructor(
    readonly kind: 'crc' | 'exception' | 'invalid' | 'wrong-slave',
    message: string,
    readonly exceptionCode?: number,
  ) {
    super(message);
  }
}

export const hex = (buf: Uint8Array) => Buffer.from(buf).toString('hex').toUpperCase().replace(/(..)(?!$)/g, '$1 ');

/** CRC-16/MODBUS (poly 0xA001 reflected, init 0xFFFF). */
export function crc16(data: Uint8Array): number {
  let crc = 0xffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

function pdu(functionCode: ReadFunctionCode, address: number, quantity: number): Buffer {
  const b = Buffer.alloc(5);
  b.writeUInt8(functionCode, 0);
  b.writeUInt16BE(address, 1);
  b.writeUInt16BE(quantity, 3);
  return b;
}

function appendCrc(frame: Buffer): Buffer {
  const crc = crc16(frame);
  const out = Buffer.alloc(frame.length + 2);
  frame.copy(out);
  out.writeUInt16LE(crc, frame.length); // CRC is sent low byte first
  return out;
}

/** Modbus RTU request: slave, PDU, CRC. */
export function buildRtuRead(slaveId: number, functionCode: ReadFunctionCode, address: number, quantity: number): Buffer {
  return appendCrc(Buffer.concat([Buffer.from([slaveId]), pdu(functionCode, address, quantity)]));
}

/** What a healthy slave would answer (used by the simulated field). */
export function buildRtuReadResponse(slaveId: number, functionCode: ReadFunctionCode, registers: number[]): Buffer {
  const body = Buffer.alloc(3 + registers.length * 2);
  body.writeUInt8(slaveId, 0);
  body.writeUInt8(functionCode, 1);
  body.writeUInt8(registers.length * 2, 2);
  registers.forEach((r, i) => body.writeUInt16BE(r, 3 + i * 2));
  return appendCrc(body);
}

export function buildRtuException(slaveId: number, functionCode: ReadFunctionCode, exceptionCode: number): Buffer {
  return appendCrc(Buffer.from([slaveId, functionCode | 0x80, exceptionCode]));
}

/** Validates CRC, slave address, function code and length; returns the registers. */
export function parseRtuReadResponse(frame: Buffer, slaveId: number, functionCode: ReadFunctionCode, quantity: number): number[] {
  if (frame.length < 5) throw new ModbusFrameError('invalid', `Frame too short (${frame.length} bytes)`);
  const expected = crc16(frame.subarray(0, frame.length - 2));
  if (frame.readUInt16LE(frame.length - 2) !== expected) {
    throw new ModbusFrameError('crc', `CRC mismatch: received ${hex(frame.subarray(-2))}, expected ${hex(Buffer.from([expected & 0xff, expected >> 8]))}`);
  }
  if (frame[0] !== slaveId) throw new ModbusFrameError('wrong-slave', `Reply from slave ${frame[0]}, expected ${slaveId}`);
  return parsePduResponse(frame.subarray(1, frame.length - 2), functionCode, quantity);
}

/** Modbus TCP request: MBAP header (transaction, protocol 0, length, unit) + PDU. */
export function buildTcpRead(transactionId: number, unitId: number, functionCode: ReadFunctionCode, address: number, quantity: number): Buffer {
  const header = Buffer.alloc(7);
  header.writeUInt16BE(transactionId, 0);
  header.writeUInt16BE(0, 2);
  header.writeUInt16BE(6, 4);
  header.writeUInt8(unitId, 6);
  return Buffer.concat([header, pdu(functionCode, address, quantity)]);
}

export function buildTcpReadResponse(transactionId: number, unitId: number, functionCode: ReadFunctionCode, registers: number[]): Buffer {
  const out = Buffer.alloc(9 + registers.length * 2);
  out.writeUInt16BE(transactionId, 0);
  out.writeUInt16BE(0, 2);
  out.writeUInt16BE(3 + registers.length * 2, 4);
  out.writeUInt8(unitId, 6);
  out.writeUInt8(functionCode, 7);
  out.writeUInt8(registers.length * 2, 8);
  registers.forEach((r, i) => out.writeUInt16BE(r, 9 + i * 2));
  return out;
}

/** True once a whole MBAP frame has been received. */
export const tcpFrameComplete = (buf: Buffer) => buf.length >= 6 && buf.length >= 6 + buf.readUInt16BE(4);

export function parseTcpReadResponse(frame: Buffer, transactionId: number, unitId: number, functionCode: ReadFunctionCode, quantity: number): number[] {
  if (frame.length < 9) throw new ModbusFrameError('invalid', `Frame too short (${frame.length} bytes)`);
  if (frame.readUInt16BE(2) !== 0) throw new ModbusFrameError('invalid', `Protocol id ${frame.readUInt16BE(2)} is not Modbus (0)`);
  if (frame.readUInt16BE(0) !== transactionId) throw new ModbusFrameError('invalid', `Transaction id ${frame.readUInt16BE(0)} does not match ${transactionId}`);
  if (frame[6] !== unitId) throw new ModbusFrameError('wrong-slave', `Reply from unit ${frame[6]}, expected ${unitId}`);
  return parsePduResponse(frame.subarray(7), functionCode, quantity);
}

function parsePduResponse(pduBytes: Buffer, functionCode: ReadFunctionCode, quantity: number): number[] {
  const fc = pduBytes[0] ?? 0;
  if (fc === (functionCode | 0x80)) {
    const code = pduBytes[1] ?? 0;
    throw new ModbusFrameError('exception', `Exception ${code}: ${MODBUS_EXCEPTIONS[code] ?? 'Unknown exception'}`, code);
  }
  if (fc !== functionCode) throw new ModbusFrameError('invalid', `Function code ${fc} in reply, expected ${functionCode}`);
  const byteCount = pduBytes[1] ?? 0;
  if (byteCount !== quantity * 2 || pduBytes.length < 2 + byteCount) {
    throw new ModbusFrameError('invalid', `Byte count ${byteCount} does not match ${quantity} register(s)`);
  }
  return Array.from({ length: quantity }, (_, i) => pduBytes.readUInt16BE(2 + i * 2));
}

/** Time on the wire for a serial frame: start bit + data bits + parity + stop bits per character. */
export function serialFrameMs(bytes: number, line: { baudRate: number; dataBits: number; parity: string; stopBits: number }): number {
  const bitsPerChar = 1 + line.dataBits + (line.parity === 'none' ? 0 : 1) + line.stopBits;
  return (bytes * bitsPerChar * 1000) / line.baudRate;
}
