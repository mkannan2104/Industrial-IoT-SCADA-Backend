import { z } from 'zod';
import type { DeviceProtocol, TagDataType } from './enums.js';

/**
 * Where a tag's value comes from on the device ("source"), per protocol family. The device's agent uses it to poll the
 * device; the platform validates it and hands it to the device's agent in the device configuration.
 *
 *   Modbus (TCP and RTU): register type, address (0-based protocol address), value format, word order for 32-bit
 *                         values, optional bit of a 16-bit register, and linear scaling: value = raw × scale + offset
 *   OPC UA:               node ID of the variable
 *   MQTT:                 optional field name in the device's own payload (defaults to the tag key)
 */

export const MODBUS_REGISTER_TYPES = ['holding', 'input', 'coil', 'discrete'] as const;
export type ModbusRegisterType = (typeof MODBUS_REGISTER_TYPES)[number];
export const MODBUS_VALUE_FORMATS = ['int16', 'uint16', 'int32', 'uint32', 'float32', 'bool'] as const;
export type ModbusValueFormat = (typeof MODBUS_VALUE_FORMATS)[number];
/** `big`: high word first (AB CD, the Modbus convention); `little`: low word first (CD AB, "word swapped"). */
export const MODBUS_WORD_ORDERS = ['big', 'little'] as const;
export type ModbusWordOrder = (typeof MODBUS_WORD_ORDERS)[number];

export const MODBUS_REGISTER_LABELS: Record<ModbusRegisterType, string> = {
  holding: 'Holding register',
  input: 'Input register',
  coil: 'Coil',
  discrete: 'Discrete input',
};

/** Modbus read function code for a register type. */
export function modbusFunctionCode(type: ModbusRegisterType): 1 | 2 | 3 | 4 {
  switch (type) {
    case 'coil':
      return 1;
    case 'discrete':
      return 2;
    case 'holding':
      return 3;
    case 'input':
      return 4;
    default:
      return type satisfies never;
  }
}

/** Number of 16-bit registers (or bits for coils/discrete inputs) a value occupies. */
export function modbusRegisterCount(format: ModbusValueFormat): number {
  return format === 'int32' || format === 'uint32' || format === 'float32' ? 2 : 1;
}

const isBitRegister = (t: ModbusRegisterType) => t === 'coil' || t === 'discrete';

const required = (label: string) => ({
  error: (issue: { input?: unknown }) => (issue.input === undefined || issue.input === '' ? `${label} is required` : undefined),
});

const wholeNumber = (label: string, min: number, max: number) =>
  z.coerce
    .number({ message: `${label} must be a number` })
    .int(`${label} must be a whole number`)
    .min(min, `${label} must be between ${min} and ${max}`)
    .max(max, `${label} must be between ${min} and ${max}`);

const finiteNumber = (label: string) => z.coerce.number({ message: `${label} must be a number` }).finite(`${label} must be a finite number`);

export const modbusTagSourceSchema = z
  .object({
    registerType: z.enum(MODBUS_REGISTER_TYPES, required('Register type')),
    // Explicit "required" check first: z.coerce turns a missing value into 0.
    address: z.unknown().superRefine((v, ctx) => {
      if (v === undefined || v === null || v === '') ctx.addIssue({ code: 'custom', message: 'Address is required' });
    }).pipe(wholeNumber('Address', 0, 65_535)),
    /** Defaults to `bool` for coils/discrete inputs and `uint16` for registers. */
    format: z.enum(MODBUS_VALUE_FORMATS).optional(),
    wordOrder: z.enum(MODBUS_WORD_ORDERS).default('big'),
    /** Bit 0–15 of a 16-bit register, for boolean tags read from holding/input registers. */
    bit: wholeNumber('Bit', 0, 15).optional(),
    scale: finiteNumber('Scale')
      .refine((s) => s !== 0, 'Scale must not be 0')
      .default(1),
    offset: finiteNumber('Offset').default(0),
  })
  .strict()
  .transform((s) => ({ ...s, format: s.format ?? (isBitRegister(s.registerType) ? ('bool' as const) : ('uint16' as const)) }))
  .superRefine((s, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (isBitRegister(s.registerType)) {
      if (s.format !== 'bool') issue('format', `${MODBUS_REGISTER_LABELS[s.registerType]}s hold a single bit: use format bool`);
      if (s.bit !== undefined) issue('bit', 'Bit applies to holding/input registers only');
    } else if (s.format === 'bool' && s.bit === undefined) {
      issue('bit', 'Select the bit (0–15) of the register that holds the value');
    } else if (s.format !== 'bool' && s.bit !== undefined) {
      issue('bit', 'Bit applies to the bool format only');
    }
    if (s.format === 'bool' && (s.scale !== 1 || s.offset !== 0)) issue('scale', 'Scaling does not apply to boolean values');
    const last = s.address + modbusRegisterCount(s.format) - 1;
    if (last > 65_535) issue('address', `A ${s.format} value needs registers ${s.address}–${last}, beyond 65535`);
  });
export type ModbusTagSource = z.output<typeof modbusTagSourceSchema>;

/** ns=2;s=Line1.Temperature · i=2259 · nsu=http://…;s=… (numeric, string, GUID or opaque identifiers). */
export const OPCUA_NODE_ID_PATTERN = /^(ns=\d{1,5};|nsu=[^;\s]{1,200};)?[isgb]=\S.{0,400}$/;

export const opcUaTagSourceSchema = z
  .object({
    nodeId: z
      .string(required('Node ID'))
      .trim()
      .min(1, 'Node ID is required')
      .regex(OPCUA_NODE_ID_PATTERN, 'Enter a node ID such as ns=2;s=Line1.Temperature or ns=3;i=1001'),
  })
  .strict();
export type OpcUaTagSource = z.output<typeof opcUaTagSourceSchema>;

export const mqttTagSourceSchema = z
  .object({
    /** Field (dot path) in the device's own JSON payload; the tag key when absent. */
    field: z
      .string()
      .trim()
      .max(200)
      .regex(/^[A-Za-z_$][A-Za-z0-9_$-]*(\.[A-Za-z_$][A-Za-z0-9_$-]*)*$/, 'Use a field name or dot path such as values.temp')
      .optional(),
  })
  .strict();

export const tagSourceSchemas = {
  MODBUS_TCP: modbusTagSourceSchema,
  MODBUS_RTU: modbusTagSourceSchema,
  RS232: modbusTagSourceSchema,
  ETHERNET: modbusTagSourceSchema,
  OPC_UA: opcUaTagSourceSchema,
  MQTT: mqttTagSourceSchema,
} as const satisfies Record<DeviceProtocol, z.ZodType>;

export type TagSource = Record<string, string | number | boolean>;

/** Transport shape on the API; validated against the device's protocol by `parseTagSource`. */
export const tagSourceTransportSchema = z
  .record(z.string().max(64), z.union([z.string().max(500), z.number(), z.boolean()]))
  .refine((m) => Object.keys(m).length <= 16, 'At most 16 source settings');

/** Protocols that need a source to poll a tag. MQTT devices publish named values themselves. */
export function tagSourceRequired(protocol: DeviceProtocol): boolean {
  return protocol !== 'MQTT';
}

/** Modbus TCP, Ethernet, RS-485 and RS-232 share register addressing. */
const isModbusFamily = (p: DeviceProtocol) => p === 'MODBUS_TCP' || p === 'MODBUS_RTU' || p === 'RS232' || p === 'ETHERNET';
const sourceFamily = (p: DeviceProtocol) => (isModbusFamily(p) ? 'MODBUS' : p);
export function sameSourceFamily(a: DeviceProtocol, b: DeviceProtocol): boolean {
  return sourceFamily(a) === sourceFamily(b);
}

const isRegisterType = (v: unknown): v is ModbusRegisterType => MODBUS_REGISTER_TYPES.some((t) => t === v);
const isValueFormat = (v: unknown): v is ModbusValueFormat => MODBUS_VALUE_FORMATS.some((f) => f === v);

export interface TagSourceIssue {
  /** Field inside `source`, e.g. "address"; empty for the source as a whole. */
  path: string;
  message: string;
}

/**
 * Validates a tag source for the device protocol and the tag data type, applying defaults.
 * Used by the API (authoritative) and the console (immediate feedback).
 */
export function parseTagSource(
  protocol: DeviceProtocol,
  dataType: TagDataType,
  value: unknown,
): { success: true; data: TagSource } | { success: false; issues: TagSourceIssue[] } {
  const parsed = tagSourceSchemas[protocol].safeParse(value ?? {});
  if (!parsed.success) {
    return {
      success: false,
      issues: parsed.error.issues.map((i) => ({
        path: i.path.map(String).join('.'),
        message: i.code === 'unrecognized_keys' ? `Unknown source setting(s) for ${protocol}: ${i.keys.join(', ')}` : i.message,
      })),
    };
  }
  const data: TagSource = {};
  for (const [k, v] of Object.entries(parsed.data)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') data[k] = v;
  }
  const issues: TagSourceIssue[] = [];
  if (isModbusFamily(protocol)) {
    const format = String(data.format);
    if (dataType === 'BOOLEAN' && format !== 'bool') issues.push({ path: 'format', message: 'Boolean tags need a coil, a discrete input or a register bit (format bool)' });
    if (dataType !== 'BOOLEAN' && format === 'bool') issues.push({ path: 'format', message: 'Format bool is for boolean tags' });
    if (dataType === 'INTEGER' && format === 'float32') issues.push({ path: 'format', message: 'float32 values need a float tag' });
    if (dataType === 'INTEGER' && (!Number.isInteger(Number(data.scale)) || !Number.isInteger(Number(data.offset)))) {
      issues.push({ path: 'scale', message: 'Fractional scale or offset produces decimals: use a float tag' });
    }
  }
  return issues.length > 0 ? { success: false, issues } : { success: true, data };
}

/** One-line summary, e.g. "Holding register 100 · float32 · × 0.1" or "ns=2;s=Line1.Temp". */
export function describeTagSource(protocol: DeviceProtocol, source: TagSource | null): string {
  if (!source) return tagSourceRequired(protocol) ? 'Not mapped' : 'Tag key';
  switch (protocol) {
    case 'MODBUS_TCP':
    case 'MODBUS_RTU':
    case 'RS232':
    case 'ETHERNET': {
      const type = isRegisterType(source.registerType) ? MODBUS_REGISTER_LABELS[source.registerType] : String(source.registerType);
      const format = source.format;
      const parts = [`${type} ${String(source.address)}${source.bit === undefined ? '' : `.${String(source.bit)}`}`];
      if (isValueFormat(format) && format !== 'bool') parts.push(modbusRegisterCount(format) === 2 ? `${format} (${String(source.wordOrder)} word order)` : format);
      if (source.scale !== undefined && Number(source.scale) !== 1) parts.push(`× ${String(source.scale)}`);
      if (source.offset !== undefined && Number(source.offset) !== 0) parts.push(`${Number(source.offset) < 0 ? '−' : '+'} ${Math.abs(Number(source.offset))}`);
      return parts.join(' · ');
    }
    case 'OPC_UA':
      return String(source.nodeId);
    case 'MQTT':
      return source.field ? `Field ${String(source.field)}` : 'Tag key';
    default:
      return protocol satisfies never;
  }
}
