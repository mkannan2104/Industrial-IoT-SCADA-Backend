import {
  ethernetConfigSchema,
  modbusRtuConfigSchema,
  modbusTcpConfigSchema,
  opcUaConfigSchema,
  type DeviceProtocol,
  type OpcUaConfig,
} from '@industrix/contracts';
import type { Clock } from './clock.js';
import { AgentError } from './errors.js';
import { hostAndPortOfEndpoint, type FieldIo } from './field-io.js';
import type { Logger } from './logger.js';
import { ModbusConnection, type ModbusChannel } from './modbus/connection.js';
import type { SerialLineSettings } from './modbus/link.js';
import type { ExchangeTarget } from './modbus/master.js';

/**
 * The physical thing a device is reached through. Devices with the same key share it: one TCP socket for several
 * unit IDs behind one host:port, one serial port handle for several slaves on an RS-485 bus.
 */
export type ModbusEndpoint =
  | { kind: 'tcp'; key: string; label: string; host: string; port: number; connectTimeoutMs: number }
  | { kind: 'serial'; key: string; label: string; line: SerialLineSettings };

export interface OpcUaEndpoint {
  kind: 'opcua';
  key: string;
  label: string;
}

export type Endpoint = ModbusEndpoint | OpcUaEndpoint;

export type ResolvedSettings =
  | { type: 'modbus'; framing: 'tcp' | 'rtu'; endpoint: ModbusEndpoint; unit: ExchangeTarget }
  | { type: 'opcua'; endpoint: OpcUaEndpoint; config: OpcUaConfig }
  | { type: 'unsupported'; reason: string }
  | { type: 'invalid'; reason: string };

function issues(list: readonly { path: PropertyKey[]; message: string }[]): string {
  return list.map((i) => `${i.path.map(String).join('.') || 'config'}: ${i.message}`).join('; ');
}

export function serialKey(path: string): string {
  return `serial:${path}`;
}

/** Validates a device's protocol settings and says which endpoint (and which unit on it) they address. */
export function resolveSettings(protocol: DeviceProtocol, config: unknown): ResolvedSettings {
  switch (protocol) {
    case 'MODBUS_TCP':
    case 'ETHERNET': {
      const parsed = (protocol === 'MODBUS_TCP' ? modbusTcpConfigSchema : ethernetConfigSchema).safeParse(config);
      if (!parsed.success) return { type: 'invalid', reason: issues(parsed.error.issues) };
      const { host, port, unitId, timeoutMs } = parsed.data;
      return {
        type: 'modbus',
        framing: 'tcp',
        endpoint: { kind: 'tcp', key: `tcp:${host.toLowerCase()}:${port}`, label: `${host}:${port}`, host, port, connectTimeoutMs: timeoutMs },
        unit: { unitId, timeoutMs },
      };
    }
    case 'MODBUS_RTU':
    case 'RS232': {
      const parsed = modbusRtuConfigSchema.safeParse(config);
      if (!parsed.success) return { type: 'invalid', reason: issues(parsed.error.issues) };
      const { serialPort, baudRate, dataBits, parity, stopBits, slaveId, timeoutMs } = parsed.data;
      return {
        type: 'modbus',
        framing: 'rtu',
        endpoint: { kind: 'serial', key: serialKey(serialPort), label: serialPort, line: { serialPort, baudRate, dataBits, parity, stopBits } },
        unit: { unitId: slaveId, timeoutMs },
      };
    }
    case 'OPC_UA': {
      const parsed = opcUaConfigSchema.safeParse(config);
      if (!parsed.success) return { type: 'invalid', reason: issues(parsed.error.issues) };
      let hostPort: { host: string; port: number };
      try {
        hostPort = hostAndPortOfEndpoint(parsed.data.endpointUrl);
      } catch (error) {
        return { type: 'invalid', reason: error instanceof AgentError ? error.message : String(error) };
      }
      return {
        type: 'opcua',
        endpoint: { kind: 'opcua', key: `opcua:${hostPort.host.toLowerCase()}:${hostPort.port}`, label: parsed.data.endpointUrl },
        config: parsed.data,
      };
    }
    case 'MQTT':
      return { type: 'unsupported', reason: 'MQTT devices publish through their own session: there is nothing to poll' };
    default:
      return { type: 'unsupported', reason: `Protocol ${String(protocol)} is not supported` };
  }
}

/** True when two serial endpoints use the same line settings. */
export function sameLine(a: SerialLineSettings, b: SerialLineSettings): boolean {
  return a.baudRate === b.baudRate && a.dataBits === b.dataBits && a.parity === b.parity && a.stopBits === b.stopBits;
}

export interface ConnectionDeps {
  io: FieldIo;
  clock: Clock;
  logger: Logger;
}

/** Opens nothing yet: the connection connects lazily on the first read. `unit` is the default unit of the link. */
export function createModbusConnection(endpoint: ModbusEndpoint, unit: ExchangeTarget, deps: ConnectionDeps): ModbusConnection {
  return new ModbusConnection({
    label: endpoint.label,
    createLink: endpoint.kind === 'tcp' ? () => deps.io.tcpLink({ host: endpoint.host, port: endpoint.port, connectTimeoutMs: endpoint.connectTimeoutMs }) : () => deps.io.serialLink(endpoint.line),
    framing: endpoint.kind === 'tcp' ? 'tcp' : 'rtu',
    unitId: unit.unitId,
    timeoutMs: unit.timeoutMs,
    clock: deps.clock,
    logger: deps.logger,
  });
}

/** How a device's poller gets its Modbus channel: a dedicated connection (agent) or a view of a shared one (collector). */
export type ModbusChannelFactory = (endpoint: ModbusEndpoint, unit: ExchangeTarget) => ModbusChannel;
