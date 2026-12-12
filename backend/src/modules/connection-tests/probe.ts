import {
  diagnosticProbeSchema,
  modbusFunctionCode,
  modbusRegisterCount,
  modbusTagSourceSchema,
  opcUaTagSourceSchema,
  parseTagSource,
  type ConnectionTestTarget,
  type DeviceProtocol,
  type DiagnosticProbe,
  type TagDataType,
} from '@industrix/contracts';
import { Errors } from '../../common/http/app-exception.js';

/** Default OPC UA read: Server_ServerStatus_State, which every server exposes. */
export const SERVER_STATE_NODE = 'ns=0;i=2259';

export interface ProbeTag {
  key: string;
  name: string;
  unit: string | null;
  dataType: TagDataType;
  source: unknown;
}

const isModbus = (p: DeviceProtocol) => p === 'MODBUS_TCP' || p === 'ETHERNET' || p === 'MODBUS_RTU' || p === 'RS232';

/** MQTT devices have no register model: the test only checks that the agent can reach the device. Ethernet is a register-mapped Modbus link. */
export const connectOnly = (p: DeviceProtocol) => p === 'MQTT';

const FUNCTION_LABELS: Record<1 | 2 | 3 | 4, string> = { 1: 'Coil', 2: 'Discrete input', 3: 'Holding register', 4: 'Input register' };

/** Builds the read-only probe for a tag. Returns null when the tag has no usable source for the protocol. */
export function probeForTag(protocol: DeviceProtocol, tag: ProbeTag): DiagnosticProbe | null {
  if (tag.source === null || connectOnly(protocol)) return null;
  // Full check (including the data-type rules) first; then the protocol schema for typed values.
  if (!parseTagSource(protocol, tag.dataType, tag.source).success) return null;
  const tagInfo = { key: tag.key, name: tag.name, ...(tag.unit ? { unit: tag.unit } : {}) };
  if (isModbus(protocol)) {
    const m = modbusTagSourceSchema.safeParse(tag.source);
    if (!m.success) return null;
    const s = m.data;
    return diagnosticProbeSchema.parse({
      modbus: {
        functionCode: modbusFunctionCode(s.registerType),
        address: s.address,
        quantity: modbusRegisterCount(s.format),
        format: s.format,
        wordOrder: s.wordOrder,
        ...(s.bit === undefined ? {} : { bit: s.bit }),
        scale: s.scale,
        offset: s.offset,
      },
      tag: tagInfo,
    });
  }
  const o = opcUaTagSourceSchema.safeParse(tag.source);
  return o.success ? diagnosticProbeSchema.parse({ opcua: { nodeId: o.data.nodeId }, tag: tagInfo }) : null;
}

/** Probe for an explicit register/node target, or the protocol default. Rejects targets of another protocol. */
export function probeForTarget(protocol: DeviceProtocol, target: Exclude<ConnectionTestTarget, { tagId: string }> | undefined): DiagnosticProbe {
  if (!target) return diagnosticProbeSchema.parse({});
  if ('registerType' in target) {
    if (!isModbus(protocol)) throw Errors.validation('Registers apply to Modbus devices', [{ path: 'target.registerType', message: 'Use a node ID for OPC UA' }]);
    return diagnosticProbeSchema.parse({ modbus: { functionCode: modbusFunctionCode(target.registerType), address: target.address, quantity: 1 } });
  }
  if (protocol !== 'OPC_UA') throw Errors.validation('Node IDs apply to OPC UA devices', [{ path: 'target.nodeId', message: 'Use a register for Modbus devices' }]);
  return diagnosticProbeSchema.parse({ opcua: { nodeId: target.nodeId } });
}

/** Human description of what a test reads, e.g. "Tag voltage · Holding register 0 · uint16 · × 0.1". */
export function describeProbe(protocol: DeviceProtocol, probe: DiagnosticProbe): string {
  const tag = probe.tag ? `Tag ${probe.tag.key} · ` : '';
  if (isModbus(protocol)) {
    const m = probe.modbus;
    const range = !m.format && m.quantity > 1 ? `${m.address}–${m.address + m.quantity - 1}` : String(m.address);
    const parts = [`${FUNCTION_LABELS[m.functionCode]} ${range}${m.bit === undefined ? '' : `.${m.bit}`}`];
    if (m.format && m.format !== 'bool') parts.push(m.format);
    if (m.scale !== 1) parts.push(`× ${m.scale}`);
    if (m.offset !== 0) parts.push(`${m.offset < 0 ? '−' : '+'} ${Math.abs(m.offset)}`);
    return tag + parts.join(' · ');
  }
  if (protocol === 'OPC_UA') {
    return tag + (probe.opcua.nodeId === SERVER_STATE_NODE && !probe.tag ? `ServerStatus.State (${SERVER_STATE_NODE})` : probe.opcua.nodeId);
  }
  return "The device's own MQTT session";
}

/** Stored probe of a test row; rows from before probes were stored read as the default probe. */
export function storedProbe(value: unknown): DiagnosticProbe {
  const parsed = diagnosticProbeSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : diagnosticProbeSchema.parse({});
}
