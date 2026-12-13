import { describe, expect, it } from 'vitest';
import { systemClock } from '../clock.js';
import { silentLogger } from '../logger.js';
import { FakeLink } from '../testing/fake-link.js';
import { rtuReply } from '../testing/fake-modbus-server.js';
import { ModbusConnection } from './connection.js';
import { ModbusMaster } from './master.js';

const req = { functionCode: 3 as const, address: 0, quantity: 1 };

function master(link: FakeLink, timeoutMs = 300): ModbusMaster {
  return new ModbusMaster(link, { framing: 'rtu', unitId: 7, timeoutMs });
}

describe('Modbus RTU over a byte link', () => {
  it('sends the request frame with CRC and decodes the reply', async () => {
    const link = new FakeLink(() => rtuReply(7, [3, 2, 0x09, 0x08]));
    const result = await master(link).read(req);
    expect(result).toEqual({ kind: 'registers', registers: [0x0908] });
    expect(link.written[0]?.subarray(0, 6).toString('hex')).toBe('070300000001');
    expect(link.written[0]).toHaveLength(8);
  });

  it('assembles a reply that arrives in fragments', async () => {
    const reply = rtuReply(7, [3, 2, 0x00, 0x2a]);
    const link = new FakeLink(() => [reply.subarray(0, 2), reply.subarray(2, 5), reply.subarray(5)]);
    expect(await master(link).read(req)).toEqual({ kind: 'registers', registers: [42] });
  });

  it('reports a CRC error', async () => {
    const bad = rtuReply(7, [3, 2, 0, 1]);
    bad[bad.length - 2] = (bad[bad.length - 2] ?? 0) ^ 0x55;
    await expect(master(new FakeLink(() => bad)).read(req)).rejects.toMatchObject({ code: 'RS485_CRC_ERROR' });
  });

  it('reports a reply from the wrong slave', async () => {
    await expect(master(new FakeLink(() => rtuReply(9, [3, 2, 0, 1]))).read(req)).rejects.toMatchObject({ code: 'RS485_WRONG_SLAVE' });
  });

  it('reports no response after the timeout', async () => {
    await expect(master(new FakeLink(() => undefined), 40).read(req)).rejects.toMatchObject({ code: 'RS485_NO_RESPONSE' });
  });

  it('reports a truncated frame as no response (with the byte count)', async () => {
    const link = new FakeLink(() => rtuReply(7, [3, 2, 0, 1]).subarray(0, 4));
    await expect(master(link, 40).read(req)).rejects.toMatchObject({ code: 'RS485_NO_RESPONSE', message: expect.stringContaining('incomplete frame') as unknown });
  });

  it('reports Modbus exceptions', async () => {
    await expect(master(new FakeLink(() => rtuReply(7, [0x83, 2]))).read(req)).rejects.toMatchObject({ code: 'MODBUS_EXCEPTION' });
  });

  it('ignores stray bytes that arrive while no request is pending', async () => {
    const link = new FakeLink(() => rtuReply(7, [3, 2, 0, 5]));
    const m = master(link);
    link.simulateClose(); // no request pending: nothing to reject
    expect(await m.read(req)).toEqual({ kind: 'registers', registers: [5] });
  });
});

function connection(createLink: () => FakeLink, clock = systemClock): ModbusConnection {
  return new ModbusConnection({ label: '/dev/ttyUSB0', createLink, framing: 'rtu', unitId: 7, timeoutMs: 250, clock, logger: silentLogger(), reconnectBaseMs: 1000, reconnectMaxMs: 8000 });
}

describe('ModbusConnection with a serial-like link', () => {
  it('keeps the port open across CRC errors and timeouts (a serial line does not desynchronise)', async () => {
    const link = new FakeLink((_, l) => (l.written.length === 1 ? undefined : rtuReply(7, [3, 2, 0, 9])));
    const c = connection(() => link);
    await expect(c.read(req)).rejects.toMatchObject({ code: 'RS485_NO_RESPONSE' });
    expect(await c.read(req)).toEqual({ kind: 'registers', registers: [9] });
    expect(link.opened).toBe(1);
    expect(link.closed).toBe(0);
    await c.close();
    expect(link.closed).toBe(1);
  });

  it('reopens the port after it disappears and backs off while it cannot be opened', async () => {
    let now = 1_000_000;
    const clock = { now: () => now };
    const first = new FakeLink(() => rtuReply(7, [3, 2, 0, 1]));
    const missing = new FakeLink();
    missing.openError = Object.assign(new Error('ENOENT'), { code: 'SERIAL_PORT_NOT_FOUND' });
    const links = [first, missing, missing, new FakeLink(() => rtuReply(7, [3, 2, 0, 2]))];
    let created = 0;
    const c = connection(() => links[created++] ?? missing, clock);
    expect(await c.read(req)).toMatchObject({ kind: 'registers', registers: [1] });
    first.simulateClose(new Error('device unplugged'));
    await expect(c.read(req)).rejects.toBeInstanceOf(Error); // reopen attempt fails
    expect(created).toBe(2);
    await expect(c.read(req)).rejects.toMatchObject({ message: expect.stringContaining('reconnect in') as unknown }); // still backing off: no new open
    expect(created).toBe(2);
    now += 1500;
    await expect(c.read(req)).rejects.toBeInstanceOf(Error);
    expect(created).toBe(3);
    now += 5000;
    expect(await c.read(req)).toMatchObject({ registers: [2] });
  });
});
