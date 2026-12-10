import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { diagnosticEventSchema, diagnosticProbeSchema, type DiagnosticEvent, type DiagnosticRequest, type DeviceProtocol } from '@industrix/contracts';
import { runDiagnostic, type FieldFault, type FieldMode } from './diagnostics.js';
import { buildTcpReadResponse } from './modbus.js';
import { buildAcknowledge, buildError } from './opcua.js';

const servers: Server[] = [];

function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('server is not listening on TCP');
  return address.port;
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

/** A local TCP server; `reply` maps each received chunk to the bytes to answer (or null to stay silent). */
async function listen(reply: (chunk: Buffer) => Buffer | null): Promise<number> {
  const server = createServer((socket) => {
    socket.on('data', (chunk) => {
      const out = reply(chunk);
      if (out) socket.write(out);
    });
    socket.on('error', () => undefined);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return portOf(server);
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = portOf(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function request(protocol: DeviceProtocol, config: Record<string, string | number>, overrides: Partial<DiagnosticRequest> = {}): DiagnosticRequest {
  return {
    requestId: randomUUID(),
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 30_000).toISOString(),
    protocol,
    config,
    probe: diagnosticProbeSchema.parse({}),
    ...overrides,
  };
}

async function run(req: DiagnosticRequest, field: FieldMode, fault: FieldFault = 'none') {
  const events: DiagnosticEvent[] = [];
  await runDiagnostic(req, {
    field,
    fault,
    knownDevices: ['EM-001'],
    emit: async (e) => {
      // Everything the runner emits must satisfy the platform contract.
      events.push(diagnosticEventSchema.parse(e));
    },
  });
  const result = events.at(-1);
  if (result?.type !== 'result') throw new Error('no result emitted');
  const finalSteps = new Map<string, string>();
  for (const e of events) if (e.type === 'step') finalSteps.set(e.step.key, e.step.status);
  return { events, result, steps: [...finalSteps] };
}

describe('connection test runner — real field', () => {
  it('reads a register from a Modbus TCP slave and validates the MBAP reply', async () => {
    const port = await listen((req) => buildTcpReadResponse(req.readUInt16BE(0), req[6]!, 3, [2312]));
    const { events, result, steps } = await run(request('MODBUS_TCP', { host: '127.0.0.1', port, unitId: 1 }), 'real');
    expect(events[0]?.type).toBe('accepted');
    expect(result).toMatchObject({ ok: true });
    expect(result.type === 'result' && result.summary).toContain('holding register 0 = 2312');
    expect(steps).toEqual([
      ['dns.resolve', 'skipped'],
      ['tcp.connect', 'passed'],
      ['modbus.request', 'passed'],
      ['modbus.decode', 'passed'],
    ]);
  });

  it('reports a Modbus exception with guidance', async () => {
    const port = await listen((req) => Buffer.from([req[0]!, req[1]!, 0, 0, 0, 3, req[6]!, 0x83, 0x02]));
    const { result } = await run(request('MODBUS_TCP', { host: '127.0.0.1', port }), 'real');
    expect(result).toMatchObject({ ok: false, error: { code: 'MODBUS_EXCEPTION', message: expect.stringContaining('Illegal data address') } });
  });

  it('distinguishes a refused port from a silent device', async () => {
    const refused = await run(request('MODBUS_TCP', { host: '127.0.0.1', port: await closedPort() }), 'real');
    expect(refused.result).toMatchObject({ ok: false, error: { code: 'TCP_CONNECT_REFUSED' } });

    const silentPort = await listen(() => null);
    const silent = await run(request('MODBUS_TCP', { host: '127.0.0.1', port: silentPort, timeoutMs: 200 }), 'real');
    expect(silent.result).toMatchObject({ ok: false, error: { code: 'TCP_TIMEOUT' } });
    expect(silent.steps).toContainEqual(['modbus.request', 'failed']);
  });

  it('completes the OPC UA Hello/Acknowledge handshake and marks unverified stages as skipped', async () => {
    const port = await listen((chunk) => (chunk.toString('ascii', 0, 4) === 'HELF' ? buildAcknowledge() : null));
    const { result, steps } = await run(request('OPC_UA', { endpointUrl: `opc.tcp://127.0.0.1:${port}/UA` }), 'real');
    expect(result).toMatchObject({ ok: true });
    expect(steps).toContainEqual(['opcua.hello', 'passed']);
    expect(steps).toContainEqual(['opcua.session', 'skipped']);
  });

  it('reports an OPC UA Error message and a non-OPC-UA port', async () => {
    const errPort = await listen(() => buildError(0x80_3a_00_00, 'BadTcpEndpointUrlInvalid'));
    const refused = await run(request('OPC_UA', { endpointUrl: `opc.tcp://127.0.0.1:${errPort}/wrong` }), 'real');
    expect(refused.result).toMatchObject({ ok: false, error: { code: 'OPCUA_HANDSHAKE_FAILED', message: expect.stringContaining('BadTcpEndpointUrlInvalid') } });

    const httpPort = await listen(() => Buffer.from('HTTP/1.1 400 Bad Request\r\n\r\n'));
    const http = await run(request('OPC_UA', { endpointUrl: `opc.tcp://127.0.0.1:${httpPort}` }), 'real');
    expect(http.result).toMatchObject({ ok: false, error: { code: 'OPCUA_HANDSHAKE_FAILED' } });
  });

  it('reports a missing serial port', async () => {
    const { result } = await run(request('MODBUS_RTU', { serialPort: '/dev/ttyINDUSTRIX-missing', slaveId: 3 }), 'real');
    expect(result).toMatchObject({ ok: false, error: { code: 'SERIAL_PORT_NOT_FOUND' } });
  });
});

describe('connection test runner — simulated field', () => {
  const rtu = { serialPort: '/dev/ttyUSB0', baudRate: 19200, parity: 'even', slaveId: 7, timeoutMs: 100 };

  it('polls an RS-485 slave and labels the result as simulated', async () => {
    const { result, steps } = await run(request('MODBUS_RTU', rtu), 'simulated');
    expect(result).toMatchObject({ ok: true, metrics: expect.objectContaining({ attempts: 1, txBytes: 8 }) });
    expect(result.type === 'result' && result.summary).toMatch(/^Simulated: Slave 7 on \/dev\/ttyUSB0 \(19200 8E1\)/);
    expect(steps.map(([k]) => k)).toEqual(['field.mode', 'serial.open', 'rs485.exchange', 'modbus.decode']);
  });

  it.each([
    ['no-response', 'RS485_NO_RESPONSE'],
    ['crc-error', 'RS485_CRC_ERROR'],
    ['wrong-slave', 'RS485_WRONG_SLAVE'],
    ['exception', 'MODBUS_EXCEPTION'],
    ['port-missing', 'SERIAL_PORT_NOT_FOUND'],
    ['port-busy', 'SERIAL_PORT_BUSY'],
  ] as const)('injects %s on the RS-485 bus as %s', async (fault, code) => {
    const { result } = await run(request('MODBUS_RTU', rtu), 'simulated', fault);
    expect(result).toMatchObject({ ok: false, error: { code, hint: expect.any(String) } });
  });

  it('simulates an OPC UA security mismatch', async () => {
    const cfg = { endpointUrl: 'opc.tcp://plc-01:4840', securityMode: 'SignAndEncrypt', securityPolicy: 'Aes256_Sha256_RsaPss' };
    const { result } = await run(request('OPC_UA', cfg), 'simulated', 'security-mismatch');
    expect(result).toMatchObject({ ok: false, error: { code: 'OPCUA_SECURITY_MISMATCH' } });
  });
});

describe('connection test runner — request checks', () => {
  it('refuses an expired request without starting', async () => {
    const req = request('MODBUS_TCP', { host: '127.0.0.1' }, { expiresAt: new Date(Date.now() - 1000).toISOString() });
    const { events, result } = await run(req, 'simulated');
    expect(events).toHaveLength(1);
    expect(result).toMatchObject({ ok: false, error: { code: 'REQUEST_EXPIRED' } });
  });

  it('reports invalid settings as CONFIG_INVALID', async () => {
    const { result } = await run(request('MODBUS_RTU', { serialPort: 'ttyUSB0' }), 'simulated');
    expect(result).toMatchObject({ ok: false, error: { code: 'CONFIG_INVALID' } });
  });
});
