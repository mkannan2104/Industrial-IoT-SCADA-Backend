import { parseProtocolConfig, type DeviceProtocol, type ProtocolConfig } from '@industrix/contracts';

/**
 * Field-bus consistency between the devices of one plant.
 *
 *  - Serial (RS-485 Modbus RTU and RS-232): every device on one serial port must use the same line settings,
 *    because the agent opens the port once; each device needs its own slave ID on that line.
 *  - Modbus TCP and Ethernet (register-mapped Modbus over a TCP socket): one unit ID at one host:port belongs to
 *    one device across both protocols (otherwise both poll the same unit).
 *
 * Only active devices are compared. Serial ports are compared by path as entered: aliases of the same adapter
 * (/dev/ttyUSB0 vs /dev/serial/by-id/…) cannot be resolved by the platform.
 */

/** Protocols that share a physical serial line. */
export const SERIAL_BUS_PROTOCOLS: readonly DeviceProtocol[] = ['MODBUS_RTU', 'RS232'];
/** Protocols that reach a Modbus unit through a TCP socket. */
export const TCP_BUS_PROTOCOLS: readonly DeviceProtocol[] = ['MODBUS_TCP', 'ETHERNET'];
export const FIELD_BUS_PROTOCOLS: readonly DeviceProtocol[] = [...SERIAL_BUS_PROTOCOLS, ...TCP_BUS_PROTOCOLS];

const isSerial = (p: DeviceProtocol) => SERIAL_BUS_PROTOCOLS.includes(p);
const isTcpBus = (p: DeviceProtocol) => TCP_BUS_PROTOCOLS.includes(p);
const sameBus = (a: DeviceProtocol, b: DeviceProtocol) => (isSerial(a) ? isSerial(b) : isTcpBus(a) ? isTcpBus(b) : a === b);

export interface BusDevice {
  id: string;
  code: string;
  protocol: DeviceProtocol;
  protocolConfig: unknown;
}

export interface BusIssue {
  path: string;
  message: string;
}

const LINE_SETTINGS = [
  { field: 'baudRate', label: 'baud rate', show: (v: unknown) => `${String(v)} baud` },
  { field: 'parity', label: 'parity', show: (v: unknown) => `parity ${String(v)}` },
  { field: 'dataBits', label: 'data bits', show: (v: unknown) => `${String(v)} data bits` },
  { field: 'stopBits', label: 'stop bits', show: (v: unknown) => `${String(v)} stop bit${v === 1 ? '' : 's'}` },
] as const;

function settings(d: BusDevice): ProtocolConfig | null {
  const parsed = parseProtocolConfig(d.protocol, d.protocolConfig);
  return parsed.success ? parsed.data : null;
}

const list = (codes: string[]) => (codes.length > 3 ? `${codes.slice(0, 3).join(', ')} and ${codes.length - 3} more` : codes.join(', '));

/** Conflicts of `candidate` (validated settings) with the other active devices of the same plant. */
export function busConflicts(candidate: { id?: string; protocol: DeviceProtocol; config: ProtocolConfig }, peers: BusDevice[]): BusIssue[] {
  const others = peers
    .filter((p) => p.id !== candidate.id && sameBus(p.protocol, candidate.protocol))
    .map((p) => ({ code: p.code, config: settings(p) }))
    .filter((p): p is { code: string; config: ProtocolConfig } => p.config !== null);
  const c = candidate.config;
  const issues: BusIssue[] = [];

  if (isSerial(candidate.protocol)) {
    const line = others.filter((p) => p.config.serialPort === c.serialPort);
    for (const s of LINE_SETTINGS) {
      const differing = line.filter((p) => p.config[s.field] !== c[s.field]);
      if (differing.length > 0) {
        const value = differing[0]!.config[s.field];
        issues.push({
          path: `protocolConfig.${s.field}`,
          message: `${list(differing.map((p) => p.code))} on ${String(c.serialPort)} use${differing.length === 1 ? 's' : ''} ${s.show(value)}; all devices on one serial line must use the same ${s.label}`,
        });
      }
    }
    const sameSlave = line.find((p) => p.config.slaveId === c.slaveId);
    if (sameSlave) {
      issues.push({ path: 'protocolConfig.slaveId', message: `Slave ID ${String(c.slaveId)} is already used by ${sameSlave.code} on ${String(c.serialPort)}` });
    }
  }

  if (isTcpBus(candidate.protocol)) {
    const host = String(c.host).toLowerCase();
    const same = others.find((p) => String(p.config.host).toLowerCase() === host && p.config.port === c.port && p.config.unitId === c.unitId);
    if (same) {
      issues.push({
        path: 'protocolConfig.unitId',
        message: `Unit ${String(c.unitId)} at ${String(c.host)}:${String(c.port)} is already used by ${same.code}`,
      });
    }
  }
  return issues;
}
