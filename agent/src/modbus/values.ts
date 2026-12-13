import type { ModbusTagSource } from '@industrix/contracts';
import { modbusRegisterCount } from '@industrix/contracts';
import { AgentError } from '../errors.js';
import type { ReadResult } from './codec.js';

export type DecodeSettings = Pick<ModbusTagSource, 'format' | 'wordOrder' | 'scale' | 'offset'> & { bit?: number | undefined };

export interface DecodedValue {
  /** Value before scaling (number, or 1/0 for booleans). */
  raw: number;
  /** Engineering value: raw × scale + offset, or a boolean. */
  value: number | boolean;
}

/** Registers (or bits) a value of this format needs. */
export function unitsForFormat(format: DecodeSettings['format']): number {
  return modbusRegisterCount(format);
}

/** Combines two registers into 4 bytes honouring the word order (big: high word first). */
function wordsToBuffer(registers: readonly number[], wordOrder: DecodeSettings['wordOrder']): Buffer {
  const hi = wordOrder === 'big' ? registers[0] : registers[1];
  const lo = wordOrder === 'big' ? registers[1] : registers[0];
  const buf = Buffer.alloc(4);
  buf.writeUInt16BE(hi ?? 0, 0);
  buf.writeUInt16BE(lo ?? 0, 2);
  return buf;
}

/**
 * Decodes the units belonging to one tag (exactly `unitsForFormat` registers, or one bit) into its value.
 * value = raw × scale + offset; booleans are not scaled.
 */
export function decodeValue(units: ReadResult, settings: DecodeSettings): DecodedValue {
  const { format, wordOrder, scale, offset } = settings;
  if (units.kind === 'bits') {
    const bit = units.bits[0];
    if (bit === undefined) throw new AgentError('MODBUS_INVALID_RESPONSE', 'No bit in the response');
    return { raw: bit ? 1 : 0, value: bit };
  }
  const regs = units.registers;
  const need = unitsForFormat(format);
  if (regs.length < need) throw new AgentError('MODBUS_INVALID_RESPONSE', `Need ${need} register(s) for ${format}, got ${regs.length}`);
  let raw: number;
  switch (format) {
    case 'bool': {
      const bit = settings.bit ?? 0;
      const state = (((regs[0] ?? 0) >> bit) & 1) === 1;
      return { raw: state ? 1 : 0, value: state };
    }
    case 'uint16':
      raw = regs[0] ?? 0;
      break;
    case 'int16':
      raw = ((regs[0] ?? 0) << 16) >> 16;
      break;
    case 'uint32':
      raw = wordsToBuffer(regs, wordOrder).readUInt32BE(0);
      break;
    case 'int32':
      raw = wordsToBuffer(regs, wordOrder).readInt32BE(0);
      break;
    case 'float32':
      raw = shortestFloat32(wordsToBuffer(regs, wordOrder).readFloatBE(0));
      break;
    default:
      return format satisfies never;
  }
  if (!Number.isFinite(raw)) throw new AgentError('MODBUS_INVALID_RESPONSE', `Value decoded as ${String(raw)} (NaN/Infinity)`);
  // 2312 × 0.1 is 231.20000000000002 in binary floating point; 12 significant digits remove that noise.
  return { raw, value: Number((raw * scale + offset).toPrecision(12)) };
}

/** Shortest decimal that is exactly the same float32 (0.1f is read as 0.1, not 0.10000000149011612). */
export function shortestFloat32(x: number): number {
  for (let digits = 1; digits <= 9; digits += 1) {
    const candidate = Number(x.toPrecision(digits));
    if (Math.fround(candidate) === x) return candidate;
  }
  return x;
}

/** Compact decimal text: 231.20000000000002 → "231.2". */
export function formatNumber(n: number): string {
  return String(Number(n.toPrecision(10)));
}
