import { z } from 'zod';
import type { DeviceProtocol } from './enums.js';

/**
 * Field-protocol settings the device's agent uses to reach the equipment. One strict schema per protocol: unknown
 * keys are rejected and defaults are applied, so stored configuration is always complete and well-formed.
 * Secrets (e.g. OPC UA user passwords) are never part of this configuration; they stay with the device's agent.
 */

export const MODBUS_BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200] as const;
export const SERIAL_PARITIES = ['none', 'even', 'odd'] as const;
export const SERIAL_DATA_BITS = [7, 8] as const;
export const SERIAL_STOP_BITS = [1, 2] as const;
export const OPCUA_SECURITY_MODES = ['None', 'Sign', 'SignAndEncrypt'] as const;
export const OPCUA_SECURITY_POLICIES = ['None', 'Basic256Sha256', 'Aes128_Sha256_RsaOaep', 'Aes256_Sha256_RsaPss'] as const;
export const OPCUA_AUTH_MODES = ['anonymous', 'username'] as const;

export type SerialParity = (typeof SERIAL_PARITIES)[number];
export type OpcUaSecurityMode = (typeof OPCUA_SECURITY_MODES)[number];
export type OpcUaSecurityPolicy = (typeof OPCUA_SECURITY_POLICIES)[number];

const HOSTNAME = /^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** IPv4 address or DNS host name as seen from the device's agent. */
const required = (label: string) => ({
  error: (issue: { input?: unknown }) => (issue.input === undefined ? `${label} is required` : undefined),
});

export const deviceHostSchema = z
  .string(required('Host'))
  .trim()
  .min(1, 'Host is required')
  .max(253)
  .refine((h) => IPV4.test(h) || (HOSTNAME.test(h) && !/^\d+(\.\d+)*$/.test(h)), 'Enter an IPv4 address (e.g. 192.168.1.20) or a host name');

const int = (min: number, max: number, label: string) =>
  z.coerce
    .number({ message: `${label} must be a number` })
    .int(`${label} must be a whole number`)
    .min(min, `${label} must be between ${min} and ${max}`)
    .max(max, `${label} must be between ${min} and ${max}`);

const timeoutMs = (fallback: number) => int(100, 30_000, 'Timeout').default(fallback);

export const modbusTcpConfigSchema = z
  .object({
    host: deviceHostSchema,
    port: int(1, 65_535, 'Port').default(502),
    /** Modbus unit identifier; 1 for most devices, 255/0 for some direct-connected devices. */
    unitId: int(0, 255, 'Unit ID').default(1),
    timeoutMs: timeoutMs(1000),
  })
  .strict();
export type ModbusTcpConfig = z.infer<typeof modbusTcpConfigSchema>;

/** Serial device on the machine running the device's agent: /dev/ttyUSB0, /dev/ttyS1, /dev/serial/by-id/…, or COM3 on Windows. */
export const SERIAL_PORT_PATTERN = /^(\/dev\/[A-Za-z0-9._:/-]{1,120}|COM[1-9]\d{0,2})$/;

export const modbusRtuConfigSchema = z
  .object({
    serialPort: z
      .string(required('Serial port'))
      .trim()
      .min(1, 'Serial port is required')
      .regex(SERIAL_PORT_PATTERN, 'Enter a serial device such as /dev/ttyUSB0 or COM3'),
    baudRate: z.coerce
      .number()
      .refine((b): b is (typeof MODBUS_BAUD_RATES)[number] => (MODBUS_BAUD_RATES as readonly number[]).includes(b), 'Select a supported baud rate')
      .default(9600),
    dataBits: z.coerce
      .number()
      .refine((b): b is 7 | 8 => b === 7 || b === 8, 'Data bits must be 7 or 8')
      .default(8),
    parity: z.enum(SERIAL_PARITIES).default('none'),
    stopBits: z.coerce
      .number()
      .refine((b): b is 1 | 2 => b === 1 || b === 2, 'Stop bits must be 1 or 2')
      .default(1),
    /** Modbus slave address on the RS-485 bus (0 is broadcast and cannot be polled). */
    slaveId: int(1, 247, 'Slave ID').default(1),
    timeoutMs: timeoutMs(1000),
  })
  .strict();
export type ModbusRtuConfig = z.infer<typeof modbusRtuConfigSchema>;

/** opc.tcp://host[:port][/path] */
export const OPCUA_ENDPOINT_PATTERN = /^opc\.tcp:\/\/([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(:(\d{1,5}))?(\/[^\s]*)?$/;

export const opcUaConfigSchema = z
  .object({
    endpointUrl: z
      .string(required('Endpoint URL'))
      .trim()
      .min(1, 'Endpoint URL is required')
      .max(500)
      .regex(OPCUA_ENDPOINT_PATTERN, 'Enter an endpoint such as opc.tcp://192.168.1.30:4840')
      .refine((u) => {
        const port = OPCUA_ENDPOINT_PATTERN.exec(u)?.[3];
        return port === undefined || (Number(port) >= 1 && Number(port) <= 65_535);
      }, 'Port must be between 1 and 65535'),
    securityMode: z.enum(OPCUA_SECURITY_MODES).default('None'),
    securityPolicy: z.enum(OPCUA_SECURITY_POLICIES).default('None'),
    authentication: z.enum(OPCUA_AUTH_MODES).default('anonymous'),
    /** Only the user name is stored; the password is configured with the device's agent. */
    username: z.string().trim().max(120).optional(),
    timeoutMs: timeoutMs(5000),
  })
  .strict()
  .superRefine((c, ctx) => {
    if ((c.securityMode === 'None') !== (c.securityPolicy === 'None')) {
      ctx.addIssue({
        code: 'custom',
        path: ['securityPolicy'],
        message: c.securityMode === 'None' ? 'Security policy must be None when security mode is None' : 'Select a security policy for Sign / SignAndEncrypt',
      });
    }
    if (c.authentication === 'username' && !c.username) {
      ctx.addIssue({ code: 'custom', path: ['username'], message: 'User name is required for username authentication' });
    }
  });
export type OpcUaConfig = z.infer<typeof opcUaConfigSchema>;

/**
 * RS-232 is a point-to-point serial link. The registers are read with Modbus RTU framing, so the line settings
 * are the same as RS-485.
 */
export const rs232ConfigSchema = modbusRtuConfigSchema;
export type Rs232Config = ModbusRtuConfig;

/** Equipment on the plant Ethernet read with Modbus registers over a TCP socket (port is explicit, unit ID as for Modbus TCP). */
export const ethernetConfigSchema = z
  .object({
    host: deviceHostSchema,
    port: z
      .union([z.number(), z.string().trim().min(1)], required('Port'))
      .transform((v) => Number(v))
      .pipe(
        z
          .number({ message: 'Port must be a number' })
          .int('Port must be a whole number')
          .min(1, 'Port must be between 1 and 65535')
          .max(65_535, 'Port must be between 1 and 65535'),
      ),
    unitId: int(0, 255, 'Unit ID').default(1),
    timeoutMs: timeoutMs(1000),
  })
  .strict();
export type EthernetConfig = z.infer<typeof ethernetConfigSchema>;

/** Devices that publish through their own MQTT session need no field settings. */
export const mqttDeviceConfigSchema = z.object({}).strict();

export const protocolConfigSchemas = {
  MODBUS_TCP: modbusTcpConfigSchema,
  MODBUS_RTU: modbusRtuConfigSchema,
  RS232: rs232ConfigSchema,
  ETHERNET: ethernetConfigSchema,
  OPC_UA: opcUaConfigSchema,
  MQTT: mqttDeviceConfigSchema,
} as const satisfies Record<DeviceProtocol, z.ZodType>;

export type ProtocolConfigValue = string | number | boolean;
export type ProtocolConfig = Record<string, ProtocolConfigValue>;

export interface ProtocolConfigIssue {
  /** Field inside protocolConfig, e.g. "baudRate". */
  path: string;
  message: string;
}

/**
 * Validates settings for a protocol and applies defaults. Used by the API (authoritative) and by the console
 * (immediate feedback), so both report identical messages.
 */
export function parseProtocolConfig(
  protocol: DeviceProtocol,
  value: unknown,
): { success: true; data: ProtocolConfig } | { success: false; issues: ProtocolConfigIssue[] } {
  const parsed = protocolConfigSchemas[protocol].safeParse(value ?? {});
  if (parsed.success) {
    const data: ProtocolConfig = {};
    for (const [k, v] of Object.entries(parsed.data)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') data[k] = v;
    }
    return { success: true, data };
  }
  return {
    success: false,
    issues: parsed.error.issues.map((i) => ({
      path: i.path.length ? i.path.map(String).join('.') : '',
      message: i.code === 'unrecognized_keys' ? `Unknown setting(s) for ${protocol}: ${i.keys.join(', ')}` : i.message,
    })),
  };
}

/** Human-readable one-line summary, e.g. "192.168.1.20:502 · unit 1" or "/dev/ttyUSB0 · 9600 8N1 · slave 3". */
export function describeProtocolConfig(protocol: DeviceProtocol, config: ProtocolConfig): string {
  const parsed = parseProtocolConfig(protocol, config);
  if (!parsed.success) return 'Incomplete configuration';
  const c = parsed.data;
  switch (protocol) {
    case 'MODBUS_TCP':
      return `${String(c.host)}:${String(c.port)} · unit ${String(c.unitId)}`;
    case 'MODBUS_RTU':
    case 'RS232': {
      const parity = String(c.parity).charAt(0).toUpperCase();
      return `${String(c.serialPort)} · ${String(c.baudRate)} ${String(c.dataBits)}${parity}${String(c.stopBits)} · slave ${String(c.slaveId)}`;
    }
    case 'ETHERNET':
      return `${String(c.host)}:${String(c.port)} · unit ${String(c.unitId)}`;
    case 'OPC_UA':
      return `${String(c.endpointUrl)} · ${String(c.securityMode)}`;
    case 'MQTT':
      return 'Publishes through its own MQTT session';
    default:
      return protocol satisfies never;
  }
}
