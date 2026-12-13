import type { ModbusTagSource } from '@industrix/contracts';
import { modbusTagSourceSchema } from '@industrix/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { systemClock } from '../clock.js';
import { silentLogger } from '../logger.js';
import { FakeModbusServer } from '../testing/fake-modbus-server.js';
import { ModbusConnection } from './connection.js';
import { TcpLink } from './link.js';
import { planBlocks, ModbusTagReader, type ModbusPollTag } from './reader.js';

function source(input: Record<string, string | number | boolean>): ModbusTagSource {
  return modbusTagSourceSchema.parse(input);
}

function tag(key: string, src: Record<string, string | number | boolean>, dataType: ModbusPollTag['dataType'] = 'FLOAT'): ModbusPollTag {
  return { key, dataType, pollingIntervalMs: 1000, source: source(src) };
}

describe('planBlocks', () => {
  it('merges adjacent and overlapping registers of the same type into one read', () => {
    const blocks = planBlocks([
      tag('a', { registerType: 'holding', address: 0, format: 'float32' }),
      tag('b', { registerType: 'holding', address: 2, format: 'uint16' }),
      tag('c', { registerType: 'holding', address: 3, format: 'int32' }),
      tag('d', { registerType: 'holding', address: 4, format: 'uint16' }),
    ]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ functionCode: 3, start: 0, quantity: 5 });
  });

  it('never reads gaps and never mixes function codes', () => {
    const blocks = planBlocks([
      tag('a', { registerType: 'holding', address: 0 }),
      tag('b', { registerType: 'holding', address: 10 }),
      tag('c', { registerType: 'input', address: 1 }),
      tag('d', { registerType: 'coil', address: 0 }),
      tag('e', { registerType: 'discrete', address: 1 }),
    ]);
    expect(blocks.map((b) => [b.functionCode, b.start, b.quantity])).toEqual([
      [1, 0, 1],
      [2, 1, 1],
      [3, 0, 1],
      [3, 10, 1],
      [4, 1, 1],
    ]);
  });

  it('splits at 125 registers and 2000 bits', () => {
    const regs = Array.from({ length: 130 }, (_, i) => tag(`r${i}`, { registerType: 'input', address: i }));
    expect(planBlocks(regs).map((b) => b.quantity)).toEqual([125, 5]);
    const bits = Array.from({ length: 2001 }, (_, i) => tag(`c${i}`, { registerType: 'coil', address: i }));
    expect(planBlocks(bits).map((b) => b.quantity)).toEqual([2000, 1]);
  });
});

describe('ModbusTagReader against a fake Modbus TCP server', () => {
  const server = new FakeModbusServer();
  let connection: ModbusConnection;
  let reader: ModbusTagReader;

  beforeEach(async () => {
    server.requests.length = 0;
    server.connections = 0;
    server.silent = false;
    server.badAddresses.clear();
    server.holding.clear();
    await server.start();
    connection = new ModbusConnection({
      label: `127.0.0.1:${server.port}`,
      createLink: () => new TcpLink({ host: '127.0.0.1', port: server.port, connectTimeoutMs: 1000 }),
      framing: 'tcp',
      unitId: 1,
      timeoutMs: 300,
      clock: systemClock,
      logger: silentLogger(),
      reconnectBaseMs: 20,
      reconnectMaxMs: 40,
    });
    reader = new ModbusTagReader(connection);
  });

  afterEach(async () => {
    await reader.close();
    await server.stop();
  });

  it('decodes all formats with scale/offset and issues a single block read', async () => {
    server.holding.set(0, 0x4366).set(1, 0x8000); // float32 230.5
    server.holding.set(2, 2312); // uint16 x0.1
    server.holding.set(3, 0xffff); // int16 -1
    server.holding.set(4, 0x0001).set(5, 0x0000); // uint32 65536
    server.holding.set(6, 0b100); // bit 2
    const results = await reader.readTags([
      tag('voltage', { registerType: 'holding', address: 0, format: 'float32' }),
      tag('current', { registerType: 'holding', address: 2, format: 'uint16', scale: 0.1 }),
      tag('temp', { registerType: 'holding', address: 3, format: 'int16' }, 'INTEGER'),
      tag('energy', { registerType: 'holding', address: 4, format: 'uint32', wordOrder: 'big' }, 'INTEGER'),
      tag('alarm', { registerType: 'holding', address: 6, format: 'bool', bit: 2 }, 'BOOLEAN'),
    ]);
    const values = Object.fromEntries(results.map((r) => [r.key, r.ok ? r.value : r.error.code]));
    expect(values).toEqual({ voltage: 230.5, current: 231.2, temp: -1, energy: 65_536, alarm: true });
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]).toMatchObject({ functionCode: 3, address: 0, quantity: 7 });
  });

  it('reads coils, discrete inputs and input registers with their own function codes', async () => {
    server.coils.set(5, true);
    server.discrete.set(7, false);
    server.input.set(9, 42);
    const results = await reader.readTags([
      tag('run', { registerType: 'coil', address: 5 }, 'BOOLEAN'),
      tag('door', { registerType: 'discrete', address: 7 }, 'BOOLEAN'),
      tag('level', { registerType: 'input', address: 9 }, 'INTEGER'),
    ]);
    expect(results.map((r) => (r.ok ? r.value : null))).toEqual([true, false, 42]);
    expect(server.requests.map((r) => r.functionCode).sort((a, b) => a - b)).toEqual([1, 2, 4]);
  });

  it('rounds INTEGER tags', async () => {
    server.holding.set(0, 1005);
    const [r] = await reader.readTags([tag('n', { registerType: 'holding', address: 0, scale: 0.01 }, 'INTEGER')]);
    expect(r).toEqual({ key: 'n', ok: true, value: 10 });
  });

  it('falls back to single reads when a block hits an illegal address, so neighbours still report', async () => {
    server.holding.set(0, 11).set(2, 33);
    server.badAddresses.add(1);
    const results = await reader.readTags([
      tag('a', { registerType: 'holding', address: 0 }),
      tag('b', { registerType: 'holding', address: 1 }),
      tag('c', { registerType: 'holding', address: 2 }),
    ]);
    expect(results.map((r) => (r.ok ? r.value : r.error.code))).toEqual([11, 'MODBUS_EXCEPTION', 33]);
  });

  it('times out on a silent device, drops the socket and recovers once it answers', async () => {
    server.holding.set(0, 7);
    server.silent = true;
    const [failed] = await reader.readTags([tag('a', { registerType: 'holding', address: 0 })]);
    expect(failed).toMatchObject({ ok: false, error: { code: 'TCP_TIMEOUT' } });
    server.silent = false;
    const [ok] = await reader.readTags([tag('a', { registerType: 'holding', address: 0 })]);
    expect(ok).toEqual({ key: 'a', ok: true, value: 7 });
    expect(server.connections).toBe(2);
  });

  it('reconnects after the server restarts, with backoff while it is down', async () => {
    server.holding.set(0, 5);
    const t = [tag('a', { registerType: 'holding', address: 0 })];
    expect((await reader.readTags(t))[0]).toMatchObject({ ok: true });
    const { port } = server;
    await server.stop();
    expect((await reader.readTags(t))[0]).toMatchObject({ ok: false });
    expect((await reader.readTags(t))[0]).toMatchObject({ ok: false, error: { code: 'TCP_CONNECT_REFUSED' } });
    await server.start(port);
    await new Promise((r) => setTimeout(r, 80));
    expect((await reader.readTags(t))[0]).toEqual({ key: 'a', ok: true, value: 5 });
  });

  it('serialises concurrent reads over one connection', async () => {
    server.holding.set(0, 1).set(50, 2);
    const [a, b] = await Promise.all([reader.readTags([tag('a', { registerType: 'holding', address: 0 })]), reader.readTags([tag('b', { registerType: 'holding', address: 50 })])]);
    expect(a[0]).toMatchObject({ ok: true, value: 1 });
    expect(b[0]).toMatchObject({ ok: true, value: 2 });
    expect(server.connections).toBe(1);
  });
});
