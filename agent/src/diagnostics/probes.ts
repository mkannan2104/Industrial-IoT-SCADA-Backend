import type { DiagnosticProbe, ModbusRtuConfig, ModbusTcpConfig, OpcUaConfig, EthernetConfig } from '@industrix/contracts';
import type { Clock } from '../clock.js';
import { errorMessage, AgentError } from '../errors.js';
import { hostAndPortOfEndpoint, type FieldIo } from '../field-io.js';
import type { Logger } from '../logger.js';
import { isBitFunction, type ReadRequest, type ReadResult } from '../modbus/codec.js';
import type { ByteLink } from '../modbus/link.js';
import { ModbusMaster } from '../modbus/master.js';
import { decodeValue, formatNumber, unitsForFormat } from '../modbus/values.js';
import { StepReporter, type EventSink, type StepSpec } from './steps.js';

/** Final outcome of a successful probe. Failures are thrown (as StepFailed) and turned into a result by the caller. */
export interface ProbeSuccess {
  summary: string;
  metrics: Record<string, number>;
}

export interface ProbeContext {
  requestId: string;
  probe: DiagnosticProbe;
  io: FieldIo;
  clock: Clock;
  logger: Logger;
  sink: EventSink;
}

const hex = (buf: Buffer): string => [...buf].map((b) => b.toString(16).padStart(2, '0')).join(' ').toUpperCase();

async function closeQuietly(link: ByteLink, logger: Logger): Promise<void> {
  try {
    await link.close();
  } catch (error) {
    logger.warn({ err: errorMessage(error) }, 'error while closing the test connection');
  }
}

export type ModbusProbeSettings =
  | { framing: 'tcp'; config: ModbusTcpConfig | EthernetConfig }
  | { framing: 'rtu'; config: ModbusRtuConfig; protocol: 'MODBUS_RTU' | 'RS232' };

function modbusPlan(settings: ModbusProbeSettings): StepSpec[] {
  if (settings.framing === 'tcp') {
    return [
      { key: 'dns.resolve', label: 'Resolve host name' },
      { key: 'tcp.connect', label: 'Open TCP connection' },
      { key: 'modbus.request', label: 'Send Modbus read request' },
      { key: 'modbus.decode', label: 'Decode Modbus response' },
    ];
  }
  const exchange = settings.protocol === 'RS232' ? 'rs232.exchange' : 'rs485.exchange';
  return [
    { key: 'serial.open', label: 'Open serial port' },
    { key: exchange, label: settings.protocol === 'RS232' ? 'Exchange frames on RS-232' : 'Exchange frames on RS-485' },
    { key: 'modbus.decode', label: 'Decode Modbus response' },
  ];
}

/** Text for the value a probe read, e.g. "voltage = 231.2 V (raw 2312)". */
export function describeReading(probe: DiagnosticProbe, request: ReadRequest, result: ReadResult): { text: string; value?: number } {
  const m = probe.modbus;
  if (probe.tag) {
    const format = m.format ?? (isBitFunction(request.functionCode) ? 'bool' : 'uint16');
    const decoded = decodeValue(result, { format, wordOrder: m.wordOrder, scale: m.scale, offset: m.offset, bit: m.bit });
    const unit = probe.tag.unit ? ` ${probe.tag.unit}` : '';
    if (typeof decoded.value === 'boolean') {
      return { text: `${probe.tag.key} = ${String(decoded.value)} (raw ${decoded.raw})`, value: decoded.raw };
    }
    return { text: `${probe.tag.key} = ${formatNumber(decoded.value)}${unit} (raw ${formatNumber(decoded.raw)})`, value: decoded.value };
  }
  const values = result.kind === 'bits' ? result.bits.map((b) => (b ? 1 : 0)) : result.registers;
  return { text: `FC${String(request.functionCode).padStart(2, '0')} address ${request.address}: [${values.join(', ')}]` };
}

/** Modbus TCP / Ethernet / RTU / RS-232 test. One read, never a write. */
export async function runModbusProbe(ctx: ProbeContext, settings: ModbusProbeSettings): Promise<ProbeSuccess> {
  const { probe, io, clock, logger } = ctx;
  const steps = new StepReporter(ctx.requestId, modbusPlan(settings), ctx.sink, clock);
  const m = probe.modbus;
  const needed = probe.tag ? unitsForFormat(m.format ?? 'uint16') : 1;
  const request: ReadRequest = { functionCode: m.functionCode, address: m.address, quantity: isBitFunction(m.functionCode) ? m.quantity : Math.max(m.quantity, needed) };
  const label = `FC${String(request.functionCode).padStart(2, '0')} address ${request.address} × ${request.quantity}`;

  let link: ByteLink;
  let framing: 'tcp' | 'rtu';
  let unitId: number;
  let timeoutMs: number;
  let exchangeKey: string;
  if (settings.framing === 'tcp') {
    const { host, port } = settings.config;
    framing = 'tcp';
    unitId = settings.config.unitId;
    timeoutMs = settings.config.timeoutMs;
    exchangeKey = 'modbus.request';
    const address = await steps.run('dns.resolve', async () => {
      const ip = await io.resolveHost(host);
      return { value: ip, detail: `${host} → ${ip}` };
    });
    link = io.tcpLink({ host: address, port, connectTimeoutMs: timeoutMs });
    await steps.run('tcp.connect', async () => {
      await link.open();
      return { value: undefined, detail: `Connected to ${address}:${port}` };
    });
  } else {
    const c = settings.config;
    framing = 'rtu';
    unitId = c.slaveId;
    timeoutMs = c.timeoutMs;
    exchangeKey = settings.protocol === 'RS232' ? 'rs232.exchange' : 'rs485.exchange';
    link = io.serialLink(c);
    await steps.run('serial.open', async () => {
      await link.open();
      return { value: undefined, detail: `${c.serialPort} opened at ${c.baudRate} ${c.dataBits}${c.parity.charAt(0).toUpperCase()}${c.stopBits}` };
    });
  }

  try {
    const master = new ModbusMaster(link, { framing, unitId, timeoutMs });
    const exchange = await steps.run(exchangeKey, async () => {
      const ex = await master.exchange(request);
      return { value: ex, detail: `${label} · TX ${hex(ex.request)} · RX ${hex(ex.response)} · ${ex.elapsedMs} ms` };
    });
    const reading = await steps.run('modbus.decode', async () => {
      const result = master.decode(request, exchange.response);
      const described = describeReading(probe, request, result);
      return { value: described, detail: described.text };
    });
    const metrics: Record<string, number> = { latencyMs: exchange.elapsedMs, [isBitFunction(request.functionCode) ? 'bits' : 'registers']: request.quantity };
    if (reading.value !== undefined) metrics.value = reading.value;
    return { summary: `${reading.text} · ${exchange.elapsedMs} ms`, metrics };
  } finally {
    await closeQuietly(link, logger);
  }
}

function showValue(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint' ? String(value) : JSON.stringify(value);
}

const OPCUA_PLAN: StepSpec[] = [
  { key: 'dns.resolve', label: 'Resolve host name' },
  { key: 'tcp.connect', label: 'Open TCP connection' },
  { key: 'opcua.session', label: 'Open OPC UA session' },
  { key: 'opcua.read', label: 'Read the node' },
];

/** OPC UA test: reachability, session (security + authentication), then one Read of the node. */
export async function runOpcUaProbe(ctx: ProbeContext, config: OpcUaConfig, password: string | undefined): Promise<ProbeSuccess> {
  const { probe, io, clock, logger } = ctx;
  const steps = new StepReporter(ctx.requestId, OPCUA_PLAN, ctx.sink, clock);
  const { host, port } = hostAndPortOfEndpoint(config.endpointUrl);
  const address = await steps.run('dns.resolve', async () => {
    const ip = await io.resolveHost(host);
    return { value: ip, detail: `${host} → ${ip}` };
  });
  await steps.run('tcp.connect', async () => {
    const link = io.tcpLink({ host: address, port, connectTimeoutMs: config.timeoutMs });
    try {
      await link.open();
    } finally {
      await closeQuietly(link, logger);
    }
    return { value: undefined, detail: `Connected to ${address}:${port}` };
  });
  const session = await steps.run('opcua.session', async () => {
    const s = await io.opcUa.connect(config, password);
    const who = config.authentication === 'username' ? `user ${config.username ?? ''}` : 'anonymous';
    return { value: s, detail: `Security ${config.securityMode}/${config.securityPolicy} · ${who}` };
  });
  try {
    const nodeId = probe.opcua.nodeId;
    const isServerState = nodeId === 'ns=0;i=2259';
    const read = await steps.run('opcua.read', async () => {
      const startedAt = clock.now();
      const [node] = await session.read([nodeId]);
      const latencyMs = clock.now() - startedAt;
      if (!node || !node.ok) {
        throw new AgentError('OPCUA_READ_FAILED', `Node ${nodeId} could not be read${node ? `: ${node.status}` : ''}`);
      }
      if (isServerState && node.value !== 0) {
        throw new AgentError('OPCUA_SERVER_NOT_RUNNING', `Server state is ${String(node.value)}, expected 0 (Running)`);
      }
      const numeric = typeof node.value === 'number' ? node.value : typeof node.value === 'boolean' ? Number(node.value) : undefined;
      const shown = isServerState ? 'Running' : showValue(node.value);
      const text = probe.tag ? `${probe.tag.key} = ${shown}${probe.tag.unit ? ` ${probe.tag.unit}` : ''}` : `${isServerState ? 'ServerStatus.State' : nodeId} = ${shown}`;
      return { value: { text, numeric, latencyMs }, detail: `${text} · ${latencyMs} ms` };
    });
    const metrics: Record<string, number> = { latencyMs: read.latencyMs };
    if (read.numeric !== undefined && Number.isFinite(read.numeric)) metrics.value = read.numeric;
    return { summary: `${read.text} · ${read.latencyMs} ms`, metrics };
  } finally {
    try {
      await session.close();
    } catch (error) {
      logger.warn({ err: errorMessage(error) }, 'error while closing the test OPC UA session');
    }
  }
}
