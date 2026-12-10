/**
 * Connection-test runner of the gateway simulator (demo tooling, NOT a production device adapter).
 *
 * Two field modes:
 *  - real:      tests from this machine over the real network. Modbus TCP: DNS → TCP connect → FC03/04 read with
 *               full MBAP validation. OPC UA: DNS → TCP connect → UA-TCP Hello/Acknowledge (secure channel, session
 *               and read need an OPC UA client stack and are reported as not verified). Modbus RTU: checks the serial
 *               device; driving an RS-485 line needs native serial support, which the simulator does not have.
 *  - simulated: a field model for demos, with realistic timing and optional fault injection. Frames are built
 *               and validated by the same codecs as the real mode (CRC, addresses, exceptions). Every result is
 *               labelled as simulated so it cannot be mistaken for a measurement.
 *
 * Tests are strictly read-only: the request schema only describes reads, and nothing here writes to a device.
 */
import { lookup } from 'node:dns/promises';
import { stat } from 'node:fs/promises';
import { isIP, Socket } from 'node:net';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  modbusRtuConfigSchema,
  modbusTcpConfigSchema,
  opcUaConfigSchema,
  type DiagnosticEvent,
  type DiagnosticRequest,
  type ModbusRtuConfig,
  type ModbusTcpConfig,
  type OpcUaConfig,
} from '@industrix/contracts';
import type { z } from 'zod';
import {
  ModbusFrameError,
  buildRtuException,
  buildRtuRead,
  buildRtuReadResponse,
  buildTcpRead,
  buildTcpReadResponse,
  hex,
  parseRtuReadResponse,
  parseTcpReadResponse,
  serialFrameMs,
  tcpFrameComplete,
  type ReadFunctionCode,
} from './modbus.js';
import { buildAcknowledge, buildHello, endpointAddress, parseHelloReply, uaFrameComplete } from './opcua.js';

export const FIELD_MODES = ['simulated', 'real'] as const;
export type FieldMode = (typeof FIELD_MODES)[number];
export const FIELD_FAULTS = ['none', 'port-missing', 'port-busy', 'no-response', 'crc-error', 'wrong-slave', 'exception', 'refused', 'security-mismatch', 'auth-failed'] as const;
export type FieldFault = (typeof FIELD_FAULTS)[number];

export class DiagnosticFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint?: string,
  ) {
    super(message);
  }
}

export interface DiagnosticContext {
  field: FieldMode;
  fault: FieldFault;
  /** Device codes configured on this gateway. */
  knownDevices: readonly string[];
  emit: (event: DiagnosticEvent) => Promise<void>;
}

interface Outcome {
  summary: string;
  metrics: Record<string, number>;
}

const RTU_ATTEMPTS = 3;
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const ms = (start: number) => Math.round(performance.now() - start);
const now = () => new Date().toISOString();

type Progress = (detail: string) => Promise<void>;

/** Emits a "running" step, runs it, and emits "passed" or "failed" with its duration. */
class Steps {
  constructor(
    private readonly requestId: string,
    private readonly emit: DiagnosticContext['emit'],
  ) {}

  async run<T>(key: string, label: string, fn: (progress: Progress) => Promise<{ value: T; detail?: string }>): Promise<T> {
    const send = (status: 'running' | 'passed' | 'failed', detail?: string, durationMs?: number) =>
      this.emit({
        type: 'step',
        requestId: this.requestId,
        ts: now(),
        step: { key, label: clip(label, 120), status, ...(detail ? { detail: clip(detail, 500) } : {}), ...(durationMs === undefined ? {} : { durationMs }) },
      });
    await send('running');
    const start = performance.now();
    try {
      const { value, detail } = await fn((note) => send('running', note));
      await send('passed', detail, ms(start));
      return value;
    } catch (err) {
      await send('failed', err instanceof Error ? err.message : String(err), ms(start));
      throw err;
    }
  }

  async skip(key: string, label: string, detail: string): Promise<void> {
    await this.emit({ type: 'step', requestId: this.requestId, ts: now(), step: { key, label, status: 'skipped', detail: clip(detail, 500) } });
  }
}

/** Runs one connection test and reports accepted → steps → result through `ctx.emit`. Never throws for test failures. */
export async function runDiagnostic(req: DiagnosticRequest, ctx: DiagnosticContext): Promise<void> {
  const prefix = ctx.field === 'simulated' ? 'Simulated: ' : '';
  if (Date.parse(req.expiresAt) <= Date.now()) {
    await ctx.emit({
      type: 'result',
      requestId: req.requestId,
      ts: now(),
      ok: false,
      summary: 'The request expired before the gateway could start it',
      error: { code: 'REQUEST_EXPIRED', message: `Deadline ${req.expiresAt} has passed`, hint: 'Check the gateway clock (NTP) and the broker link latency' },
    });
    return;
  }
  await ctx.emit({ type: 'accepted', requestId: req.requestId, ts: now() });
  const steps = new Steps(req.requestId, ctx.emit);
  const start = performance.now();
  try {
    if (ctx.field === 'simulated') {
      await steps.run('field.mode', 'Field network: simulated', async () => ({
        value: undefined,
        detail: 'Demo gateway: results come from the simulator field model, not from real equipment',
      }));
    }
    const outcome = await probe(req, ctx, steps);
    await ctx.emit({
      type: 'result',
      requestId: req.requestId,
      ts: now(),
      ok: true,
      summary: clip(prefix + outcome.summary, 500),
      metrics: { ...outcome.metrics, totalMs: ms(start) },
    });
  } catch (err) {
    const failure = err instanceof DiagnosticFailure ? err : new DiagnosticFailure('GATEWAY_INTERNAL_ERROR', err instanceof Error ? err.message : String(err));
    await ctx.emit({
      type: 'result',
      requestId: req.requestId,
      ts: now(),
      ok: false,
      summary: clip(prefix + failure.message, 500),
      error: { code: failure.code, message: clip(failure.message, 500), ...(failure.hint ? { hint: clip(failure.hint, 1000) } : {}) },
      metrics: { totalMs: ms(start) },
    });
  }
}

function config<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`).join('; ');
    throw new DiagnosticFailure('CONFIG_INVALID', `Invalid settings: ${issues}`, 'Correct the device settings and test again');
  }
  return parsed.data;
}

async function probe(req: DiagnosticRequest, ctx: DiagnosticContext, steps: Steps): Promise<Outcome> {
  const real = ctx.field === 'real';
  switch (req.protocol) {
    case 'MODBUS_TCP': {
      const cfg = config(modbusTcpConfigSchema, req.config);
      return real ? realModbusTcp(cfg, req, steps) : simulatedModbusTcp(cfg, req, steps, ctx.fault);
    }
    case 'MODBUS_RTU': {
      const cfg = config(modbusRtuConfigSchema, req.config);
      return real ? realModbusRtu(cfg, steps) : simulatedModbusRtu(cfg, req, steps, ctx.fault);
    }
    case 'OPC_UA': {
      const cfg = config(opcUaConfigSchema, req.config);
      return real ? realOpcUa(cfg, steps) : simulatedOpcUa(cfg, steps, ctx.fault);
    }
    case 'MQTT':
      return mqttDevice(req, ctx, steps);
    default:
      throw new DiagnosticFailure('PROTOCOL_UNSUPPORTED', `Protocol ${String(req.protocol)} is not supported by this gateway`);
  }
}

// ---------------------------------------------------------------- failures

const HINTS = {
  unreachable: 'Check the IP address, the gateway network interface, VLAN/routing and cabling to the device',
  refused: 'Nothing accepts connections on that port: check the port number and that the server is enabled on the device',
  timeout: 'The device or a firewall drops traffic: check the IP address, firewall rules and that the device is powered',
  dns: 'Check the host name, or use the IP address',
  rs485NoResponse:
    'Check A/B (D+/D−) polarity, 120 Ω termination at both bus ends, that baud rate / parity / stop bits match the device, and the slave ID',
  crc: 'Corrupted frames: check termination and biasing, shielded twisted pair with the shield grounded at one end, and the line settings',
  wrongSlave: 'Another device answered: two devices may share an address, or the slave ID is wrong',
} as const;

function networkFailure(err: unknown, host: string, port: number): DiagnosticFailure {
  const code = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : '';
  const message = err instanceof Error ? err.message : String(err);
  if (code === 'ECONNREFUSED') return new DiagnosticFailure('TCP_CONNECT_REFUSED', `${host}:${port} refused the connection`, HINTS.refused);
  if (code === 'ETIMEDOUT') return new DiagnosticFailure('TCP_TIMEOUT', `No TCP answer from ${host}:${port}`, HINTS.timeout);
  if (['EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'EADDRNOTAVAIL'].includes(code)) {
    return new DiagnosticFailure('HOST_UNREACHABLE', `${host} is unreachable from the gateway (${code})`, HINTS.unreachable);
  }
  return new DiagnosticFailure('HOST_UNREACHABLE', `Connection to ${host}:${port} failed: ${message}`, HINTS.unreachable);
}

function modbusFailure(err: unknown, serial: boolean): DiagnosticFailure {
  if (!(err instanceof ModbusFrameError)) return err instanceof DiagnosticFailure ? err : new DiagnosticFailure('MODBUS_INVALID_RESPONSE', String(err));
  switch (err.kind) {
    case 'crc':
      return new DiagnosticFailure('RS485_CRC_ERROR', err.message, HINTS.crc);
    case 'wrong-slave':
      return new DiagnosticFailure('RS485_WRONG_SLAVE', err.message, HINTS.wrongSlave);
    case 'exception':
      return new DiagnosticFailure(
        'MODBUS_EXCEPTION',
        `Device answered with Modbus ${err.message}`,
        err.exceptionCode === 2
          ? 'The link works, but the register does not exist: check the register map (0- vs 1-based addresses) and the function code'
          : err.exceptionCode === 1
            ? 'The link works, but the device does not support this function code: try input registers (FC04)'
            : 'The link works; the device reported a problem serving the read',
      );
    default:
      return new DiagnosticFailure('MODBUS_INVALID_RESPONSE', err.message, serial ? HINTS.crc : 'The port may belong to a different protocol or a misbehaving gateway');
  }
}

// ---------------------------------------------------------------- shared steps

async function resolveHost(steps: Steps, host: string): Promise<string> {
  if (isIP(host)) {
    await steps.skip('dns.resolve', `Resolve ${host}`, 'IP address, no lookup needed');
    return host;
  }
  return steps.run('dns.resolve', `Resolve ${host}`, async () => {
    try {
      const { address } = await lookup(host);
      return { value: address, detail: `${host} → ${address}` };
    } catch (err) {
      throw new DiagnosticFailure('DNS_FAILURE', `Cannot resolve ${host}: ${err instanceof Error ? err.message : String(err)}`, HINTS.dns);
    }
  });
}

function connectTcp(host: string, port: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new DiagnosticFailure('TCP_TIMEOUT', `No TCP answer from ${host}:${port} within ${timeoutMs} ms`, HINTS.timeout));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      socket.destroy();
      reject(networkFailure(err, host, port));
    });
    socket.connect(port, host);
  });
}

/** Writes a request and collects bytes until `complete` says the reply frame is whole. */
function exchange(socket: Socket, request: Buffer, complete: (buf: Buffer) => boolean, timeoutMs: number, what: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let received = Buffer.alloc(0);
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      settle();
    };
    const onData = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (complete(received)) finish(() => resolve(received));
    };
    const onError = (err: Error) => finish(() => reject(new DiagnosticFailure('TCP_TIMEOUT', `${what}: connection error ${err.message}`, HINTS.timeout)));
    const onClose = () =>
      finish(() =>
        reject(new DiagnosticFailure('MODBUS_INVALID_RESPONSE', `${what}: the device closed the connection after ${received.length} byte(s)`, HINTS.refused)),
      );
    const timer = setTimeout(
      () => finish(() => reject(new DiagnosticFailure('TCP_TIMEOUT', `${what}: no complete reply within ${timeoutMs} ms (${received.length} byte(s) received)`, HINTS.timeout))),
      timeoutMs,
    );
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
    socket.write(request);
  });
}

const registerKind = (fc: ReadFunctionCode) => (fc === 3 ? 'holding register' : 'input register');
const range = (address: number, quantity: number) => (quantity > 1 ? `${address}–${address + quantity - 1}` : String(address));
const lineLabel = (c: ModbusRtuConfig) => `${c.baudRate} ${c.dataBits}${c.parity[0]!.toUpperCase()}${c.stopBits}`;

// ---------------------------------------------------------------- real field

async function realModbusTcp(cfg: ModbusTcpConfig, req: DiagnosticRequest, steps: Steps): Promise<Outcome> {
  const { functionCode, address, quantity } = req.probe.modbus;
  const ip = await resolveHost(steps, cfg.host);
  const socket = await steps.run('tcp.connect', `TCP connect ${cfg.host}:${cfg.port}`, async () => {
    const s = await connectTcp(ip, cfg.port, cfg.timeoutMs);
    return { value: s, detail: `Connected to ${ip}:${cfg.port} from ${s.localAddress ?? '?'}:${s.localPort ?? '?'}` };
  });
  try {
    const transactionId = 1 + Math.floor(Math.random() * 0xfffe);
    const request = buildTcpRead(transactionId, cfg.unitId, functionCode, address, quantity);
    const reply = await steps.run('modbus.request', `Read ${registerKind(functionCode)} ${range(address, quantity)} from unit ${cfg.unitId}`, async () => {
      const start = performance.now();
      const frame = await exchange(socket, request, tcpFrameComplete, cfg.timeoutMs, `Unit ${cfg.unitId}`);
      const latencyMs = ms(start);
      return { value: { frame, latencyMs }, detail: `TX ${hex(request)} → RX ${hex(frame)} (${latencyMs} ms)` };
    });
    const registers = await steps.run('modbus.decode', 'Validate Modbus response', async () => {
      try {
        const values = parseTcpReadResponse(reply.frame, transactionId, cfg.unitId, functionCode, quantity);
        return { value: values, detail: `${registerKind(functionCode)} ${range(address, quantity)} = ${values.join(', ')}` };
      } catch (err) {
        throw modbusFailure(err, false);
      }
    });
    return {
      summary: `Unit ${cfg.unitId} at ${cfg.host}:${cfg.port} answered in ${reply.latencyMs} ms (${registerKind(functionCode)} ${address} = ${registers[0]})`,
      metrics: { latencyMs: reply.latencyMs, registers: registers.length },
    };
  } finally {
    socket.destroy();
  }
}

async function realModbusRtu(cfg: ModbusRtuConfig, steps: Steps): Promise<Outcome> {
  return steps.run<never>('serial.open', `Open ${cfg.serialPort} at ${lineLabel(cfg)}`, async () => {
    let isDevice: boolean;
    try {
      isDevice = (await stat(cfg.serialPort)).isCharacterDevice();
    } catch {
      // A missing path is the finding we report, not an internal error.
      throw new DiagnosticFailure(
        'SERIAL_PORT_NOT_FOUND',
        `${cfg.serialPort} does not exist on the gateway`,
        'Check that the RS-485 adapter is plugged in and which device it appears as (e.g. /dev/ttyUSB0, /dev/ttyACM0, /dev/serial/by-id/…)',
      );
    }
    if (!isDevice) throw new DiagnosticFailure('SERIAL_PORT_NOT_FOUND', `${cfg.serialPort} is not a serial device`, 'Select the tty device of the RS-485 adapter');
    throw new DiagnosticFailure(
      'PROTOCOL_UNSUPPORTED',
      `${cfg.serialPort} exists, but this simulator cannot set serial line parameters or drive an RS-485 transceiver`,
      'Run the test on a gateway runtime with serial support, or start the simulator with --field simulated for a demo',
    );
  });
}

async function realOpcUa(cfg: OpcUaConfig, steps: Steps): Promise<Outcome> {
  const { host, port } = endpointAddress(cfg.endpointUrl);
  const ip = await resolveHost(steps, host);
  const socket = await steps.run('tcp.connect', `TCP connect ${host}:${port}`, async () => ({
    value: await connectTcp(ip, port, cfg.timeoutMs),
    detail: `Connected to ${ip}:${port}`,
  }));
  try {
    const latencyMs = await steps.run('opcua.hello', 'OPC UA Hello / Acknowledge', async () => {
      const start = performance.now();
      const reply = parseHelloReply(await exchange(socket, buildHello(cfg.endpointUrl), uaFrameComplete, cfg.timeoutMs, 'OPC UA Hello'));
      const elapsed = ms(start);
      if (reply.kind === 'error') {
        throw new DiagnosticFailure(
          'OPCUA_HANDSHAKE_FAILED',
          `Server refused the connection: 0x${reply.statusCode.toString(16).padStart(8, '0')} ${reply.reason}`,
          'Check that the endpoint URL (including its path) matches one the server publishes',
        );
      }
      if (reply.kind === 'invalid') throw new DiagnosticFailure('OPCUA_HANDSHAKE_FAILED', reply.reason, 'Check the port: it may belong to another service');
      return { value: elapsed, detail: `Protocol v${reply.protocolVersion}, buffers ${reply.receiveBufferSize}/${reply.sendBufferSize} bytes (${elapsed} ms)` };
    });
    const notVerified = 'Not verified: needs the OPC UA client stack of a gateway runtime; the simulator checks transport and handshake only';
    await steps.skip('opcua.endpoints', `Security ${cfg.securityMode} / ${cfg.securityPolicy}`, notVerified);
    await steps.skip('opcua.session', `Session (${cfg.authentication})`, notVerified);
    await steps.skip('opcua.read', 'Read ServerStatus.State', notVerified);
    return {
      summary: `${cfg.endpointUrl} is an OPC UA server and completed the Hello/Acknowledge handshake in ${latencyMs} ms; security, session and read were not verified`,
      metrics: { latencyMs },
    };
  } finally {
    socket.destroy();
  }
}

// ---------------------------------------------------------------- simulated field

/** Demo register value: voltage × 10 at address 0, otherwise a stable pattern. */
const simulatedRegister = (address: number) => (address === 0 ? 2312 : 1000 + (address % 1000));
const jitter = (base: number) => base + Math.floor(Math.random() * Math.max(1, base * 0.3));

async function simulatedConnect(steps: Steps, host: string, port: number, timeoutMs: number, fault: FieldFault): Promise<void> {
  await steps.run('tcp.connect', `TCP connect ${host}:${port}`, async () => {
    await sleep(jitter(3));
    if (fault === 'refused') throw networkFailure(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }), host, port);
    return { value: undefined, detail: `Connected to ${host}:${port} (simulated, timeout ${timeoutMs} ms)` };
  });
}

async function simulatedResolve(steps: Steps, host: string): Promise<void> {
  if (isIP(host)) {
    await steps.skip('dns.resolve', `Resolve ${host}`, 'IP address, no lookup needed');
    return;
  }
  await steps.run('dns.resolve', `Resolve ${host}`, async () => {
    await sleep(jitter(2));
    return { value: undefined, detail: `${host} resolved (simulated)` };
  });
}

async function simulatedModbusTcp(cfg: ModbusTcpConfig, req: DiagnosticRequest, steps: Steps, fault: FieldFault): Promise<Outcome> {
  const { functionCode, address, quantity } = req.probe.modbus;
  await simulatedResolve(steps, cfg.host);
  await simulatedConnect(steps, cfg.host, cfg.port, cfg.timeoutMs, fault);
  const transactionId = 1 + Math.floor(Math.random() * 0xfffe);
  const request = buildTcpRead(transactionId, cfg.unitId, functionCode, address, quantity);
  const reply = await steps.run('modbus.request', `Read ${registerKind(functionCode)} ${range(address, quantity)} from unit ${cfg.unitId}`, async () => {
    if (fault === 'no-response') {
      await sleep(cfg.timeoutMs);
      throw new DiagnosticFailure('TCP_TIMEOUT', `Unit ${cfg.unitId}: no reply within ${cfg.timeoutMs} ms`, HINTS.timeout);
    }
    const latencyMs = jitter(8);
    await sleep(latencyMs);
    const registers = Array.from({ length: quantity }, (_, i) => simulatedRegister(address + i));
    let frame = buildTcpReadResponse(transactionId, fault === 'wrong-slave' ? (cfg.unitId + 1) % 256 : cfg.unitId, functionCode, registers);
    if (fault === 'exception') frame = Buffer.concat([frame.subarray(0, 4), Buffer.from([0, 3, cfg.unitId, functionCode | 0x80, 2])]);
    if (fault === 'crc-error') frame.writeUInt8(frame[8]! + 1, 8); // corrupt the byte count
    return { value: { frame, latencyMs }, detail: `TX ${hex(request)} → RX ${hex(frame)} (${latencyMs} ms)` };
  });
  const registers = await steps.run('modbus.decode', 'Validate Modbus response', async () => {
    try {
      const values = parseTcpReadResponse(reply.frame, transactionId, cfg.unitId, functionCode, quantity);
      return { value: values, detail: `${registerKind(functionCode)} ${range(address, quantity)} = ${values.join(', ')}` };
    } catch (err) {
      throw modbusFailure(err, false);
    }
  });
  return {
    summary: `Unit ${cfg.unitId} at ${cfg.host}:${cfg.port} answered in ${reply.latencyMs} ms (${registerKind(functionCode)} ${address} = ${registers[0]})`,
    metrics: { latencyMs: reply.latencyMs, registers: registers.length },
  };
}

async function simulatedModbusRtu(cfg: ModbusRtuConfig, req: DiagnosticRequest, steps: Steps, fault: FieldFault): Promise<Outcome> {
  const { functionCode, address, quantity } = req.probe.modbus;
  await steps.run('serial.open', `Open ${cfg.serialPort} at ${lineLabel(cfg)}`, async () => {
    await sleep(jitter(5));
    if (fault === 'port-missing') {
      throw new DiagnosticFailure('SERIAL_PORT_NOT_FOUND', `${cfg.serialPort} does not exist on the gateway`, 'Check that the RS-485 adapter is plugged in and which device it appears as');
    }
    if (fault === 'port-busy') {
      throw new DiagnosticFailure('SERIAL_PORT_BUSY', `${cfg.serialPort} is locked by another process`, 'Stop the other program using the port (e.g. a running poller) and test again');
    }
    return { value: undefined, detail: `${cfg.serialPort} opened, ${lineLabel(cfg)}, RS-485 half-duplex (simulated)` };
  });

  const request = buildRtuRead(cfg.slaveId, functionCode, address, quantity);
  const txMs = serialFrameMs(request.length, cfg);
  const exchangeResult = await steps.run('rs485.exchange', `Poll slave ${cfg.slaveId}: ${registerKind(functionCode)} ${range(address, quantity)}`, async (progress) => {
    for (let attempt = 1; attempt <= RTU_ATTEMPTS; attempt++) {
      await progress(`Attempt ${attempt}/${RTU_ATTEMPTS}: TX ${hex(request)} (${txMs.toFixed(1)} ms on the wire)`);
      if (fault === 'no-response') {
        await sleep(cfg.timeoutMs);
        continue;
      }
      const registers = Array.from({ length: quantity }, (_, i) => simulatedRegister(address + i));
      const frame =
        fault === 'exception'
          ? buildRtuException(cfg.slaveId, functionCode, 2)
          : buildRtuReadResponse(fault === 'wrong-slave' ? (cfg.slaveId % 247) + 1 : cfg.slaveId, functionCode, registers);
      if (fault === 'crc-error') frame.writeUInt8(frame[frame.length - 1]! ^ 0x5a, frame.length - 1);
      const turnaroundMs = jitter(12);
      const latencyMs = Math.round(txMs + turnaroundMs + serialFrameMs(frame.length, cfg));
      await sleep(latencyMs);
      return { value: { frame, latencyMs, attempt }, detail: `RX ${hex(frame)} after ${latencyMs} ms (attempt ${attempt})` };
    }
    throw new DiagnosticFailure(
      'RS485_NO_RESPONSE',
      `Slave ${cfg.slaveId} did not answer: ${RTU_ATTEMPTS} attempts, ${cfg.timeoutMs} ms timeout each`,
      HINTS.rs485NoResponse,
    );
  });
  const registers = await steps.run('modbus.decode', 'Check CRC, slave address and response', async () => {
    try {
      const values = parseRtuReadResponse(exchangeResult.frame, cfg.slaveId, functionCode, quantity);
      return { value: values, detail: `CRC OK · ${registerKind(functionCode)} ${range(address, quantity)} = ${values.join(', ')}` };
    } catch (err) {
      throw modbusFailure(err, true);
    }
  });
  return {
    summary: `Slave ${cfg.slaveId} on ${cfg.serialPort} (${lineLabel(cfg)}) answered in ${exchangeResult.latencyMs} ms (${registerKind(functionCode)} ${address} = ${registers[0]})`,
    metrics: { latencyMs: exchangeResult.latencyMs, attempts: exchangeResult.attempt, txBytes: request.length, rxBytes: exchangeResult.frame.length },
  };
}

async function simulatedOpcUa(cfg: OpcUaConfig, steps: Steps, fault: FieldFault): Promise<Outcome> {
  const { host, port } = endpointAddress(cfg.endpointUrl);
  await simulatedResolve(steps, host);
  await simulatedConnect(steps, host, port, cfg.timeoutMs, fault);
  const latencyMs = await steps.run('opcua.hello', 'OPC UA Hello / Acknowledge', async () => {
    buildHello(cfg.endpointUrl);
    if (fault === 'no-response') {
      await sleep(cfg.timeoutMs);
      throw new DiagnosticFailure('OPCUA_HANDSHAKE_FAILED', `No Acknowledge within ${cfg.timeoutMs} ms`, 'Check that the port belongs to the OPC UA server');
    }
    const elapsed = jitter(6);
    await sleep(elapsed);
    const reply = parseHelloReply(buildAcknowledge());
    if (reply.kind !== 'ack') throw new DiagnosticFailure('OPCUA_HANDSHAKE_FAILED', 'Unexpected reply');
    return { value: elapsed, detail: `Protocol v${reply.protocolVersion}, buffers ${reply.receiveBufferSize}/${reply.sendBufferSize} bytes (${elapsed} ms)` };
  });
  await steps.run('opcua.endpoints', `Security ${cfg.securityMode} / ${cfg.securityPolicy}`, async () => {
    await sleep(jitter(10));
    if (fault === 'security-mismatch') {
      throw new DiagnosticFailure(
        'OPCUA_SECURITY_MISMATCH',
        `The server does not offer ${cfg.securityMode} / ${cfg.securityPolicy} (offers None/None and SignAndEncrypt/Basic256Sha256)`,
        'Select a mode and policy the server offers, and trust the gateway certificate on the server for Sign / SignAndEncrypt',
      );
    }
    return { value: undefined, detail: `Endpoint offers ${cfg.securityMode} / ${cfg.securityPolicy} (simulated)` };
  });
  await steps.run('opcua.session', `Session (${cfg.authentication}${cfg.username ? `: ${cfg.username}` : ''})`, async () => {
    await sleep(jitter(15));
    if (fault === 'auth-failed') {
      throw new DiagnosticFailure('OPCUA_AUTH_FAILED', 'ActivateSession failed: BadUserAccessDenied', 'Check the user name, and the password configured on the gateway');
    }
    return { value: undefined, detail: 'CreateSession / ActivateSession succeeded (simulated)' };
  });
  await steps.run('opcua.read', 'Read ServerStatus.State', async () => {
    await sleep(jitter(4));
    return { value: undefined, detail: 'ns=0;i=2259 = Running (0)' };
  });
  return { summary: `${cfg.endpointUrl} accepted a ${cfg.securityMode} session and reports Running`, metrics: { latencyMs } };
}

async function mqttDevice(req: DiagnosticRequest, ctx: DiagnosticContext, steps: Steps): Promise<Outcome> {
  await steps.run('mqtt.session', 'Gateway broker session', async () => ({ value: undefined, detail: 'The gateway is connected to the broker' }));
  if (!req.device) {
    await steps.skip('gateway.device', 'Device on this gateway', 'Unsaved device: nothing to look up');
    return { summary: 'MQTT devices publish through the gateway session, which is connected', metrics: {} };
  }
  const device = req.device;
  await steps.run('gateway.device', `Device ${device} on this gateway`, async () => {
    if (!ctx.knownDevices.includes(device)) {
      throw new DiagnosticFailure('CONFIG_INVALID', `${device} is not configured on this gateway`, "Add the device to the gateway's device list");
    }
    return { value: undefined, detail: `${device} is configured and publishing` };
  });
  return { summary: `${device} publishes through the gateway session`, metrics: {} };
}
