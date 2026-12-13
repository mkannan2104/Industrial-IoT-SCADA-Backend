import { diagnosticEventSchema, topics, type DiagnosticEvent, type DiagnosticRequest } from '@industrix/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentError } from '../errors.js';
import { silentLogger } from '../logger.js';
import { FakeLink } from '../testing/fake-link.js';
import { FakeMqtt } from '../testing/fake-mqtt.js';
import { rtuReply } from '../testing/fake-modbus-server.js';
import { buildTcpFrame } from '../modbus/codec.js';
import { ManualClock, fakeIo, type FakeIoOptions } from '../testing/fixtures.js';
import type { OpcUaConnector, OpcUaNodeValue, OpcUaSession } from '../opcua/types.js';
import { DiagnosticsService } from './service.js';

type ResultEvent = Extract<DiagnosticEvent, { type: 'result' }>;

function isResult(e: DiagnosticEvent): e is ResultEvent {
  return e.type === 'result';
}

function fail(message: string): never {
  throw new Error(message);
}

const REQUEST_ID = '6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f';

/** MBAP reply for a TCP test: echoes the transaction id of the request. */
function tcpReply(unit: number, pdu: number[]): (frame: Buffer) => Buffer {
  return (frame) => buildTcpFrame(frame.readUInt16BE(0), unit, Buffer.from(pdu));
}

function request(overrides: Partial<DiagnosticRequest> = {}, now = Date.parse('2026-12-12T10:00:00.000Z')): DiagnosticRequest {
  return {
    requestId: REQUEST_ID,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 45_000).toISOString(),
    device: 'EM-001',
    protocol: 'MODBUS_TCP',
    config: { host: 'meter.local', port: 502, unitId: 1, timeoutMs: 100 },
    probe: { modbus: { functionCode: 3, address: 0, quantity: 1, wordOrder: 'big', scale: 1, offset: 0 }, opcua: { nodeId: 'ns=0;i=2259' } },
    ...overrides,
  };
}

function setup(io: FakeIoOptions = {}, opcUaPassword?: string) {
  const mqtt = new FakeMqtt();
  mqtt.connected = true;
  const clock = new ManualClock();
  const resume = vi.fn<() => void>();
  const pausePolling = vi.fn<() => Promise<() => void>>(() => Promise.resolve(resume));
  const service = new DiagnosticsService({
    mqtt,
    responseTopic: topics.diagnosticsResponse('PLANT-1', 'EM-001'),
    accepts: (r) => r.device === 'EM-001',
    io: fakeIo(io),
    clock,
    logger: silentLogger(),
    opcUaPassword: opcUaPassword,
    acquire: pausePolling,
  });
  const events = (): DiagnosticEvent[] => mqtt.on('/diagnostics/response').map((p) => diagnosticEventSchema.parse(JSON.parse(p.payload)));
  const result = (): ResultEvent => {
    const r = events().filter(isResult);
    expect(r).toHaveLength(1);
    return r[0] ?? fail('no result event');
  };
  const steps = () =>
    events()
      .filter((e) => e.type === 'step')
      .map((e) => `${e.step.key}:${e.step.status}`);
  return { mqtt, clock, service, resume, pausePolling, events, result, steps };
}

describe('Modbus TCP test', () => {
  it('reports accepted, steps in order and a tag-aware result (value, unit, raw, latency)', async () => {
    const t = setup({ tcpLink: () => new FakeLink(tcpReply(1, [3, 2, 0x09, 0x08])), resolveHost: () => Promise.resolve('10.0.0.5') });
    const req = request();
    req.probe.modbus = { ...req.probe.modbus, format: 'uint16', scale: 0.1 };
    req.probe.tag = { key: 'voltage', name: 'Voltage', unit: 'V' };
    await t.service.handle(req);
    const events = t.events();
    expect(events[0]?.type).toBe('accepted');
    expect(events.at(-1)?.type).toBe('result');
    expect(t.steps()).toEqual([
      'dns.resolve:running',
      'dns.resolve:passed',
      'tcp.connect:running',
      'tcp.connect:passed',
      'modbus.request:running',
      'modbus.request:passed',
      'modbus.decode:running',
      'modbus.decode:passed',
    ]);
    const r = t.result();
    expect(r.ok).toBe(true);
    expect(r.summary).toContain('voltage = 231.2 V (raw 2312)');
    expect(r.metrics).toMatchObject({ value: 231.2, registers: 1 });
    expect(r.metrics?.latencyMs).toBeGreaterThanOrEqual(0);
    const decode = events.find((e) => e.type === 'step' && e.step.key === 'modbus.decode' && e.step.status === 'passed');
    expect(decode?.type === 'step' && decode.step.detail).toBe('voltage = 231.2 V (raw 2312)');
    expect(t.pausePolling).toHaveBeenCalledTimes(1);
    expect(t.resume).toHaveBeenCalledTimes(1);
  });

  it('uses the settings of the request (address, function code, port) and shows TX/RX frames', async () => {
    const written: Buffer[] = [];
    const t = setup({
      tcpLink: (host, port) => {
        expect([host, port]).toEqual(['10.0.0.5', 1502]);
        return new FakeLink((frame) => {
          written.push(frame);
          return tcpReply(1, [4, 4, 0, 1, 0, 2])(frame);
        });
      },
      resolveHost: () => Promise.resolve('10.0.0.5'),
    });
    const req = request({ config: { host: 'meter.local', port: 1502, unitId: 1, timeoutMs: 100 } });
    req.probe.modbus = { functionCode: 4, address: 9, quantity: 2, wordOrder: 'big', scale: 1, offset: 0 };
    await t.service.handle(req);
    expect(written[0]?.subarray(7).toString('hex')).toBe('0400090002');
    expect(t.result().summary).toContain('FC04 address 9: [1, 2]');
  });

  it.each([
    ['DNS_FAILURE', () => Promise.reject(new AgentError('DNS_FAILURE', 'no such host')), undefined, 'dns.resolve:failed'],
    ['TCP_CONNECT_REFUSED', () => Promise.resolve('10.0.0.5'), Object.assign(new AgentError('TCP_CONNECT_REFUSED', 'refused')), 'tcp.connect:failed'],
  ] as const)('maps %s to the failing step, skips the rest and still finishes with a result', async (code, resolveHost, openError, failedStep) => {
    const link = new FakeLink();
    link.openError = openError;
    const t = setup({ resolveHost, tcpLink: () => link });
    await t.service.handle(request());
    const r = t.result();
    expect(r).toMatchObject({ ok: false, error: { code } });
    expect(r.error?.hint).toBeTruthy();
    expect(t.steps()).toContain(failedStep);
    expect(t.steps().at(-1)).toMatch(/:skipped$/);
    expect(t.resume).toHaveBeenCalledTimes(1);
  });

  it('maps a silent device to TCP_TIMEOUT', async () => {
    const t = setup({ tcpLink: () => new FakeLink(), resolveHost: () => Promise.resolve('10.0.0.5') });
    await t.service.handle(request());
    expect(t.result().error?.code).toBe('TCP_TIMEOUT');
    expect(t.steps()).toContain('modbus.request:failed');
  });

  it('maps a Modbus exception reply to MODBUS_EXCEPTION in the decode step', async () => {
    const t = setup({ tcpLink: () => new FakeLink(tcpReply(1, [0x83, 2])), resolveHost: () => Promise.resolve('10.0.0.5') });
    await t.service.handle(request());
    expect(t.result().error).toMatchObject({ code: 'MODBUS_EXCEPTION' });
    expect(t.steps()).toContain('modbus.request:passed');
    expect(t.steps()).toContain('modbus.decode:failed');
  });
});

const rtuRequest = (protocol: 'MODBUS_RTU' | 'RS232' = 'MODBUS_RTU') =>
  request({ protocol, config: { serialPort: '/dev/ttyUSB0', baudRate: 19_200, dataBits: 8, parity: 'even', stopBits: 1, slaveId: 7, timeoutMs: 100 } });

describe('Modbus RTU / RS-232 test', () => {
  it('runs serial.open, rs485.exchange and modbus.decode and reads a bit tag', async () => {
    const t = setup({ serialLink: () => new FakeLink(() => rtuReply(7, [3, 2, 0x00, 0x04])) });
    const req = rtuRequest();
    req.probe.modbus = { functionCode: 3, address: 0, quantity: 1, format: 'bool', bit: 2, wordOrder: 'big', scale: 1, offset: 0 };
    req.probe.tag = { key: 'alarm', name: 'Alarm' };
    await t.service.handle(req);
    expect(t.steps().filter((s) => s.endsWith(':passed'))).toEqual(['serial.open:passed', 'rs485.exchange:passed', 'modbus.decode:passed']);
    const r = t.result();
    expect(r.summary).toContain('alarm = true (raw 1)');
    expect(r.metrics?.value).toBe(1);
  });

  it('uses rs232.exchange for RS-232', async () => {
    const t = setup({ serialLink: () => new FakeLink(() => rtuReply(7, [3, 2, 0, 1])) });
    await t.service.handle(rtuRequest('RS232'));
    expect(t.steps()).toContain('rs232.exchange:passed');
    expect(t.result().ok).toBe(true);
  });

  it.each([
    ['SERIAL_PORT_NOT_FOUND', new AgentError('SERIAL_PORT_NOT_FOUND', 'Serial port /dev/ttyUSB0 does not exist')],
    ['SERIAL_PORT_BUSY', new AgentError('SERIAL_PORT_BUSY', 'in use')],
    ['SERIAL_PORT_ACCESS_DENIED', new AgentError('SERIAL_PORT_ACCESS_DENIED', 'denied')],
  ])('maps a port open failure to %s', async (code, error) => {
    const link = new FakeLink();
    link.openError = error;
    const t = setup({ serialLink: () => link });
    await t.service.handle(rtuRequest());
    expect(t.result().error?.code).toBe(code);
    expect(t.steps()[1]).toBe('serial.open:failed');
  });

  it('maps no reply, CRC error and wrong slave', async () => {
    const noReply = setup({ serialLink: () => new FakeLink() });
    await noReply.service.handle(rtuRequest());
    expect(noReply.result().error?.code).toBe('RS485_NO_RESPONSE');

    const crc = rtuReply(7, [3, 2, 0, 1]);
    crc[crc.length - 1] = (crc[crc.length - 1] ?? 0) ^ 0xff;
    const badCrc = setup({ serialLink: () => new FakeLink(() => crc) });
    await badCrc.service.handle(rtuRequest());
    expect(badCrc.result().error?.code).toBe('RS485_CRC_ERROR');

    const wrong = setup({ serialLink: () => new FakeLink(() => rtuReply(3, [3, 2, 0, 1])) });
    await wrong.service.handle(rtuRequest());
    expect(wrong.result().error?.code).toBe('RS485_WRONG_SLAVE');
  });
});

describe('request handling rules', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup({ tcpLink: () => new FakeLink(tcpReply(1, [3, 2, 0, 1])) });
  });

  it('refuses a request that was already expired when the platform issued it, without touching the equipment', async () => {
    const issued = request();
    await t.service.handle({ ...issued, expiresAt: issued.issuedAt });
    expect(t.events().map((e) => e.type)).toEqual(['result']);
    expect(t.result().error?.code).toBe('REQUEST_EXPIRED');
    expect(t.pausePolling).not.toHaveBeenCalled();
  });

  it('does not depend on this machine clock agreeing with the platform clock', async () => {
    // The platform clock is two minutes behind this machine's clock: the request must still be served.
    await t.service.handle(request({}, t.clock.now() - 120_000));
    expect(t.result().ok).toBe(true);
  });

  it('answers DEVICE_BUSY while another test runs, and accepts again afterwards', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const busy = setup({ resolveHost: async () => { await gate; return '10.0.0.5'; }, tcpLink: () => new FakeLink(tcpReply(1, [3, 2, 0, 1])) });
    const first = busy.service.handle(request());
    await new Promise((r) => setTimeout(r, 5));
    await busy.service.handle(request({ requestId: '11111111-2222-4333-8444-555555555555' }));
    const refused = busy.events().find((e) => e.type === 'result' && e.requestId === '11111111-2222-4333-8444-555555555555');
    expect(refused).toMatchObject({ ok: false, error: { code: 'DEVICE_BUSY' } });
    release?.();
    await first;
    expect(busy.events().filter((e) => e.type === 'result' && e.requestId === REQUEST_ID)).toHaveLength(1);
    await busy.service.handle(request({ requestId: '22222222-2222-4333-8444-555555555555' }));
    expect(busy.events().filter((e) => e.type === 'accepted')).toHaveLength(2);
  });

  it('reports PROTOCOL_UNSUPPORTED for MQTT and CONFIG_INVALID for broken settings', async () => {
    await t.service.handle(request({ protocol: 'MQTT', config: {} }));
    expect(t.result().error?.code).toBe('PROTOCOL_UNSUPPORTED');
    const bad = setup();
    await bad.service.handle(request({ config: { host: 'meter.local', port: 99_999 } }));
    expect(bad.result().error?.code).toBe('CONFIG_INVALID');
    expect(bad.resume).toHaveBeenCalledTimes(1);
  });

  it('answers a malformed request that still carries a requestId, and ignores garbage', async () => {
    await t.service.handleMessage(Buffer.from(JSON.stringify({ requestId: REQUEST_ID, nonsense: true })));
    expect(t.result().error?.code).toBe('CONFIG_INVALID');
    const quiet = setup();
    await quiet.service.handleMessage(Buffer.from('not json'));
    await quiet.service.handleMessage(Buffer.from('{"foo":1}'));
    expect(quiet.events()).toHaveLength(0);
  });

  it('ignores requests addressed to another device', async () => {
    await t.service.handle(request({ device: 'EM-999' }));
    expect(t.events()).toHaveLength(0);
  });

  it('parses the raw MQTT payload end to end', async () => {
    await t.service.handleMessage(Buffer.from(JSON.stringify(request())));
    expect(t.result().ok).toBe(true);
  });
});

const opcRequest = (nodeId = 'ns=0;i=2259', config: Record<string, string | number> = {}) =>
  request({
    protocol: 'OPC_UA',
    config: { endpointUrl: 'opc.tcp://plc.local:4840', securityMode: 'None', securityPolicy: 'None', authentication: 'anonymous', timeoutMs: 100, ...config },
    probe: { modbus: { functionCode: 3, address: 0, quantity: 1, wordOrder: 'big', scale: 1, offset: 0 }, opcua: { nodeId } },
  });

const connector = (values: OpcUaNodeValue[], connectError?: AgentError) => ({
  connect: vi.fn<OpcUaConnector['connect']>(() =>
    connectError
      ? Promise.reject(connectError)
      : Promise.resolve({ read: vi.fn<OpcUaSession['read']>(() => Promise.resolve(values)), close: vi.fn<OpcUaSession['close']>(() => Promise.resolve()) }),
  ),
});

describe('OPC UA test', () => {
  it('walks dns.resolve, tcp.connect, opcua.session, opcua.read for the default node', async () => {
    const t = setup({ opcUa: connector([{ ok: true, value: 0 }]), tcpLink: () => new FakeLink() });
    await t.service.handle(opcRequest());
    expect(t.steps().filter((s) => s.endsWith(':passed'))).toEqual(['dns.resolve:passed', 'tcp.connect:passed', 'opcua.session:passed', 'opcua.read:passed']);
    expect(t.result()).toMatchObject({ ok: true, summary: expect.stringContaining('ServerStatus.State = Running') as unknown });
  });

  it('reports the tag value for a tag probe and never passes the password into events', async () => {
    const c = connector([{ ok: true, value: 41.5 }]);
    const t = setup({ opcUa: c, tcpLink: () => new FakeLink() }, 'pa$$word');
    const req = opcRequest('ns=2;s=Line1.Temp', { authentication: 'username', username: 'operator' });
    req.probe.tag = { key: 'temperature', name: 'Temperature', unit: '°C' };
    await t.service.handle(req);
    expect(c.connect).toHaveBeenCalledWith(expect.objectContaining({ username: 'operator' }), 'pa$$word');
    expect(t.result().summary).toContain('temperature = 41.5 °C');
    expect(t.result().metrics?.value).toBe(41.5);
    expect(JSON.stringify(t.events())).not.toContain('pa$$word');
  });

  it.each([
    ['OPCUA_AUTH_FAILED', new AgentError('OPCUA_AUTH_FAILED', 'rejected')],
    ['OPCUA_SECURITY_MISMATCH', new AgentError('OPCUA_SECURITY_MISMATCH', 'no endpoint')],
    ['OPCUA_HANDSHAKE_FAILED', new AgentError('OPCUA_HANDSHAKE_FAILED', 'hello failed')],
  ])('passes %s from the session step to the result', async (code, error) => {
    const t = setup({ opcUa: connector([], error), tcpLink: () => new FakeLink() });
    await t.service.handle(opcRequest());
    expect(t.result().error?.code).toBe(code);
    expect(t.steps()).toContain('opcua.session:failed');
    expect(t.steps().at(-1)).toBe('opcua.read:skipped');
  });

  it('flags a server that is not Running', async () => {
    const t = setup({ opcUa: connector([{ ok: true, value: 4 }]), tcpLink: () => new FakeLink() });
    await t.service.handle(opcRequest());
    expect(t.result().error?.code).toBe('OPCUA_SERVER_NOT_RUNNING');
  });
});
