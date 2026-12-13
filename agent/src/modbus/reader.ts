import { modbusFunctionCode, type ModbusTagSource } from '@industrix/contracts';
import { AgentError } from '../errors.js';
import { shapeValue, type PollTagBase, type TagReader, type TagReadResult } from '../polling/types.js';
import { isBitFunction, maxQuantity, type ReadFunctionCode, type ReadResult } from './codec.js';
import type { ModbusChannel } from './connection.js';
import { decodeValue, unitsForFormat } from './values.js';

export interface ModbusPollTag extends PollTagBase {
  source: ModbusTagSource;
}

interface Placed {
  tag: ModbusPollTag;
  functionCode: ReadFunctionCode;
  start: number;
  units: number;
}

export interface Block {
  functionCode: ReadFunctionCode;
  start: number;
  quantity: number;
  members: Placed[];
}

function place(tag: ModbusPollTag): Placed {
  const functionCode = modbusFunctionCode(tag.source.registerType);
  // Coils and discrete inputs are one bit; a bool format on a register reads that single register.
  const units = isBitFunction(functionCode) ? 1 : unitsForFormat(tag.source.format);
  return { tag, functionCode, start: tag.source.address, units };
}

/**
 * Plans block reads: tags of the same function code whose ranges overlap or touch are merged into one request,
 * up to 125 registers (FC03/04) or 2000 bits (FC01/02). Gaps are never read, so no address that no tag asked
 * for is ever requested.
 */
export function planBlocks(tags: readonly ModbusPollTag[]): Block[] {
  const placed = tags.map(place).sort((a, b) => a.functionCode - b.functionCode || a.start - b.start);
  const blocks: Block[] = [];
  let current: Block | undefined;
  for (const p of placed) {
    const end = p.start + p.units;
    if (current && current.functionCode === p.functionCode && p.start <= current.start + current.quantity && Math.max(end, current.start + current.quantity) - current.start <= maxQuantity(p.functionCode)) {
      current.quantity = Math.max(end, current.start + current.quantity) - current.start;
      current.members.push(p);
    } else {
      current = { functionCode: p.functionCode, start: p.start, quantity: p.units, members: [p] };
      blocks.push(current);
    }
  }
  return blocks;
}

function slice(result: ReadResult, offset: number, units: number): ReadResult {
  return result.kind === 'bits'
    ? { kind: 'bits', bits: result.bits.slice(offset, offset + units) }
    : { kind: 'registers', registers: result.registers.slice(offset, offset + units) };
}

/** Errors that say something about one request only; anything else means the equipment link is unusable right now. */
const REQUEST_LEVEL_ERRORS = new Set(['MODBUS_EXCEPTION', 'MODBUS_INVALID_RESPONSE', 'RS485_CRC_ERROR', 'RS485_WRONG_SLAVE']);

export class ModbusTagReader implements TagReader<ModbusPollTag> {
  constructor(private readonly connection: ModbusChannel) {}

  async readTags(tags: readonly ModbusPollTag[]): Promise<TagReadResult[]> {
    const results: TagReadResult[] = [];
    let abort: AgentError | undefined;
    for (const block of planBlocks(tags)) {
      if (abort) {
        for (const m of block.members) results.push({ key: m.tag.key, ok: false, error: abort });
        continue;
      }
      let blockResult: ReadResult | undefined;
      try {
        blockResult = await this.connection.read({ functionCode: block.functionCode, address: block.start, quantity: block.quantity });
      } catch (error) {
        const failure = error instanceof AgentError ? error : new AgentError('UNEXPECTED', error instanceof Error ? error.message : String(error), { cause: error });
        if (failure.code === 'MODBUS_EXCEPTION' && block.members.length > 1) {
          // One unreadable address must not hide its neighbours: retry the members one by one.
          for (const member of block.members) {
            results.push(...(await this.readSingle(member)));
          }
          continue;
        }
        if (!REQUEST_LEVEL_ERRORS.has(failure.code)) abort = failure;
        for (const m of block.members) results.push({ key: m.tag.key, ok: false, error: failure });
        continue;
      }
      for (const m of block.members) results.push(decodeMember(m, slice(blockResult, m.start - block.start, m.units)));
    }
    return results;
  }

  private async readSingle(member: Placed): Promise<TagReadResult[]> {
    try {
      const result = await this.connection.read({ functionCode: member.functionCode, address: member.start, quantity: member.units });
      return [decodeMember(member, result)];
    } catch (error) {
      const failure = error instanceof AgentError ? error : new AgentError('UNEXPECTED', error instanceof Error ? error.message : String(error), { cause: error });
      return [{ key: member.tag.key, ok: false, error: failure }];
    }
  }

  release(): Promise<void> {
    return this.connection.release();
  }

  close(): Promise<void> {
    return this.connection.close();
  }
}

function decodeMember(member: Placed, units: ReadResult): TagReadResult {
  try {
    const { value } = decodeValue(units, member.tag.source);
    return { key: member.tag.key, ok: true, value: shapeValue(member.tag.dataType, value) };
  } catch (error) {
    const failure = error instanceof AgentError ? error : new AgentError('MODBUS_INVALID_RESPONSE', error instanceof Error ? error.message : String(error), { cause: error });
    return { key: member.tag.key, ok: false, error: failure };
  }
}
