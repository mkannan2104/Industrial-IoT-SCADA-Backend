import {
  DEVICE_PROTOCOLS,
  DEVICE_TYPE_PROTOCOLS,
  MODBUS_BAUD_RATES,
  OPCUA_AUTH_MODES,
  OPCUA_SECURITY_MODES,
  OPCUA_SECURITY_POLICIES,
  SERIAL_DATA_BITS,
  SERIAL_PARITIES,
  SERIAL_STOP_BITS,
  PROTOCOL_LABELS,
  parseProtocolConfig,
  protocolConfigSchemas,
  type DeviceProtocol,
  type DeviceType,
  type ProtocolConfig,
  type ProtocolConfigIssue,
} from '@industrix/contracts';
import type { SelectOption } from '@/components/ui/select';

/**
 * Structured protocol settings. The field list mirrors the contract schemas in protocols.ts (validation and
 * defaults always come from the contract); this module only adds labels, input kinds and display formatting.
 */

export interface ProtocolFieldSpec {
  name: string;
  label: string;
  kind: 'text' | 'number' | 'select';
  options?: SelectOption[];
  placeholder?: string;
  hint?: string;
  unit?: string;
  min?: number;
  max?: number;
  /** Shows the required marker even for non-text inputs (the contract has no default for it). */
  required?: boolean;
  /** Takes the full row of the two-column grid. */
  wide?: boolean;
  /** Only shown (and sent) when this returns true for the current draft. */
  visible?: (draft: ProtocolDraft) => boolean;
}

/** Protocols the contract offers for a device type, in display order. */
export const protocolsForType = (type: DeviceType): readonly DeviceProtocol[] => DEVICE_TYPE_PROTOCOLS[type];

export const protocolOptionsFor = (type: DeviceType): SelectOption[] => protocolsForType(type).map((p) => ({ value: p, label: PROTOCOL_LABELS[p] }));

/** Form-side values: everything is a string, exactly as the inputs hold it. */
export type ProtocolDraft = Record<string, string>;
export type ProtocolDrafts = Record<DeviceProtocol, ProtocolDraft>;

const opts = (values: readonly (string | number)[], labels: Record<string, string> = {}): SelectOption[] =>
  values.map((v) => ({ value: String(v), label: labels[String(v)] ?? String(v) }));

const PARITY_LABELS: Record<string, string> = { none: 'None', even: 'Even', odd: 'Odd' };
const SECURITY_MODE_LABELS: Record<string, string> = { None: 'None', Sign: 'Sign', SignAndEncrypt: 'Sign and encrypt' };
const AUTH_LABELS: Record<string, string> = { anonymous: 'Anonymous', username: 'User name' };

const timeout = (fallback: number): ProtocolFieldSpec => ({
  name: 'timeoutMs',
  label: 'Response timeout',
  kind: 'number',
  unit: 'ms',
  min: 100,
  max: 30_000,
  hint: `100–30000 ms, default ${fallback}`,
});

const SERIAL_FIELDS: ProtocolFieldSpec[] = [
    { name: 'serialPort', label: 'Serial port', kind: 'text', placeholder: '/dev/ttyUSB0', hint: 'Device path on the machine that reads it (the server for platform collection, the agent machine for a remote agent), e.g. /dev/ttyUSB0, /dev/serial/by-id/… or COM3', wide: true },
    { name: 'baudRate', label: 'Baud rate', kind: 'select', options: opts(MODBUS_BAUD_RATES) },
    { name: 'parity', label: 'Parity', kind: 'select', options: opts(SERIAL_PARITIES, PARITY_LABELS) },
    { name: 'dataBits', label: 'Data bits', kind: 'select', options: opts(SERIAL_DATA_BITS) },
    { name: 'stopBits', label: 'Stop bits', kind: 'select', options: opts(SERIAL_STOP_BITS) },
    { name: 'slaveId', label: 'Slave ID', kind: 'number', min: 1, max: 247, hint: 'Address of this device on the bus (1–247)' },
    timeout(1000),
  ];

export const PROTOCOL_FIELDS: Record<DeviceProtocol, ProtocolFieldSpec[]> = {
  MODBUS_TCP: [
    { name: 'host', label: 'Host', kind: 'text', placeholder: '192.168.1.20', hint: 'IPv4 address or host name, as reachable from the platform collector (or the remote agent)' },
    { name: 'port', label: 'Port', kind: 'number', min: 1, max: 65_535, hint: 'Modbus TCP default is 502' },
    { name: 'unitId', label: 'Unit ID', kind: 'number', min: 0, max: 255, hint: 'Usually 1; 255 or 0 for some direct-connected devices' },
    timeout(1000),
  ],
  MODBUS_RTU: SERIAL_FIELDS,
  RS232: SERIAL_FIELDS,
  ETHERNET: [
    { name: 'host', label: 'Host', kind: 'text', placeholder: '192.168.1.20', hint: 'IPv4 address or host name, as reachable from the platform collector (or the remote agent)' },
    { name: 'port', label: 'Port', kind: 'number', min: 1, max: 65_535, required: true, hint: 'TCP port the equipment listens on (Modbus TCP default is 502)' },
    { name: 'unitId', label: 'Unit ID', kind: 'number', min: 0, max: 255, hint: 'Usually 1; 255 or 0 for some direct-connected devices' },
    timeout(1000),
  ],
  OPC_UA: [
    { name: 'endpointUrl', label: 'Endpoint URL', kind: 'text', placeholder: 'opc.tcp://192.168.1.30:4840', hint: 'opc.tcp://host:port/path, as reachable from the platform collector (or the remote agent)', wide: true },
    { name: 'securityMode', label: 'Security mode', kind: 'select', options: opts(OPCUA_SECURITY_MODES, SECURITY_MODE_LABELS) },
    { name: 'securityPolicy', label: 'Security policy', kind: 'select', options: opts(OPCUA_SECURITY_POLICIES), hint: 'None only with security mode None' },
    { name: 'authentication', label: 'Authentication', kind: 'select', options: opts(OPCUA_AUTH_MODES, AUTH_LABELS) },
    {
      name: 'username',
      label: 'User name',
      kind: 'text',
      hint: 'The password is never entered in the platform; configure it on the collector or remote agent that reads the device.',
      visible: (d) => d.authentication === 'username',
    },
    timeout(5000),
  ],
  MQTT: [],
};

export const PROTOCOL_HELP: Record<DeviceProtocol, string> = {
  MODBUS_TCP: 'The platform collector (or the remote agent) connects to the equipment over the network and reads its registers.',
  MODBUS_RTU: 'RS-485 bus. All devices on one serial port must use the same baud rate, parity, data and stop bits; each needs its own slave ID.',
  RS232: 'RS-232 point-to-point serial link, read with Modbus RTU framing: the line settings must match the equipment exactly.',
  ETHERNET: 'Register-mapped Modbus link over TCP/IP. The platform collector (or the remote agent) connects to this host and port and reads the registers mapped on the tags.',
  OPC_UA: 'The platform collector (or the remote agent) opens the OPC UA session. Passwords are never stored in the platform.',
  MQTT: 'No field settings: the device publishes to the platform over MQTT itself.',
};

/** Contract defaults per protocol (fields without a default are absent). */
export function protocolDefaults(protocol: DeviceProtocol): ProtocolConfig {
  const shape = protocolConfigSchemas[protocol].shape as Record<string, { safeParse: (v: unknown) => { success: boolean; data?: unknown } }>;
  const out: ProtocolConfig = {};
  for (const [key, schema] of Object.entries(shape)) {
    const r = schema.safeParse(undefined);
    if (r.success && (typeof r.data === 'string' || typeof r.data === 'number' || typeof r.data === 'boolean')) out[key] = r.data;
  }
  return out;
}

/** Draft for one protocol: contract defaults, overlaid with stored settings when they belong to that protocol. */
export function toDraft(protocol: DeviceProtocol, stored?: ProtocolConfig): ProtocolDraft {
  const values = { ...protocolDefaults(protocol), ...(stored ?? {}) };
  const draft: ProtocolDraft = {};
  for (const f of PROTOCOL_FIELDS[protocol]) draft[f.name] = values[f.name] === undefined ? '' : String(values[f.name]);
  return draft;
}

export function initialDrafts(current?: { protocol: DeviceProtocol; protocolConfig: ProtocolConfig }): ProtocolDrafts {
  return Object.fromEntries(
    DEVICE_PROTOCOLS.map((p) => [p, toDraft(p, current?.protocol === p ? current.protocolConfig : undefined)]),
  ) as ProtocolDrafts;
}

export function visibleFields(protocol: DeviceProtocol, draft: ProtocolDraft): ProtocolFieldSpec[] {
  return PROTOCOL_FIELDS[protocol].filter((f) => !f.visible || f.visible(draft));
}

/**
 * Draft → raw settings for the contract parser. Hidden fields are left out; blank numbers are left out so the
 * contract default applies; blank text stays so the contract reports the field as required.
 */
export function draftToRaw(protocol: DeviceProtocol, draft: ProtocolDraft | undefined): Record<string, string> {
  const d = draft ?? {};
  const raw: Record<string, string> = {};
  for (const f of visibleFields(protocol, d)) {
    const v = (d[f.name] ?? '').trim();
    if (v === '' && f.kind === 'number') continue;
    raw[f.name] = v;
  }
  return raw;
}

/** Validates a draft with the contract: typed settings (defaults applied) or issues keyed by field. */
export function parseDraft(protocol: DeviceProtocol, draft: ProtocolDraft | undefined): { success: true; data: ProtocolConfig } | { success: false; issues: ProtocolConfigIssue[] } {
  return parseProtocolConfig(protocol, draftToRaw(protocol, draft));
}

/** Read-only display of stored settings: labelled values in field order. */
export function describeFields(protocol: DeviceProtocol, config: ProtocolConfig): { label: string; value: string }[] {
  const draft = toDraft(protocol, config);
  return visibleFields(protocol, draft)
    .filter((f) => config[f.name] !== undefined && config[f.name] !== '')
    .map((f) => {
      const raw = String(config[f.name]);
      const option = f.options?.find((o) => o.value === raw);
      return { label: f.label, value: option ? option.label : f.unit ? `${raw} ${f.unit}` : raw };
    });
}
