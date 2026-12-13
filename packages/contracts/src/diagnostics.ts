import { z } from 'zod';
import { codeSchema } from './common.js';
import { DEVICE_PROTOCOLS, type DeviceProtocol } from './enums.js';
import { isoTimestampSchema } from './mqtt.js';
import { protocolConfigSchema } from './devices.js';
import type { ProtocolConfig } from './protocols.js';
import { MODBUS_REGISTER_TYPES, MODBUS_VALUE_FORMATS, MODBUS_WORD_ORDERS, OPCUA_NODE_ID_PATTERN } from './tag-sources.js';

/**
 * Connection tests ("diagnostics") are executed BY THE DEVICE'S AGENT, because only the agent can reach the equipment
 * (serial line, plant LAN). The platform sends a read-only test request over MQTT and the agent streams
 * progress and a final result back.
 *
 *   industrix/v1/{plant}/{device}/diagnostics/request    platform → device agent (QoS 1). The device may only subscribe here.
 *   industrix/v1/{plant}/{device}/diagnostics/response   device agent → platform (QoS 1): accepted / step / result events
 *
 * Safety: a request can only describe read operations (the probe schema has no write variants). An agent must
 * refuse anything else and must never write to a device while testing.
 */

export const DIAGNOSTIC_RUN_STATUSES = ['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'TIMED_OUT'] as const;
export type DiagnosticRunStatus = (typeof DIAGNOSTIC_RUN_STATUSES)[number];
export const FINAL_DIAGNOSTIC_STATUSES: readonly DiagnosticRunStatus[] = ['SUCCEEDED', 'FAILED', 'TIMED_OUT'];

export const DIAGNOSTIC_STEP_STATUSES = ['running', 'passed', 'failed', 'skipped'] as const;
export type DiagnosticStepStatus = (typeof DIAGNOSTIC_STEP_STATUSES)[number];

/**
 * Well-known failure codes reported by device agents (others are accepted and shown verbatim).
 * The console maps them to troubleshooting guidance.
 */
export const DIAGNOSTIC_ERROR_CODES = {
  CONFIG_INVALID: 'Protocol settings are incomplete or invalid',
  PROTOCOL_UNSUPPORTED: 'The device agent does not support this protocol or test',
  REQUEST_EXPIRED: 'The request reached the device agent after its deadline',
  COLLECTOR_BUSY: 'The platform collector is already running too many tests',
  DEVICE_BUSY: 'The device agent is already running a test',
  SERIAL_PORT_NOT_FOUND: 'Serial port does not exist on the agent machine',
  SERIAL_PORT_BUSY: 'Serial port is in use by another process',
  SERIAL_PORT_ACCESS_DENIED: 'The agent has no permission to open the serial port',
  SERIAL_CONFIG_FAILED: 'Serial line settings were rejected by the port driver',
  RS485_NO_RESPONSE: 'No reply from the slave on the RS-485 bus',
  RS485_CRC_ERROR: 'Corrupted frames on the RS-485 bus (CRC errors)',
  RS485_WRONG_SLAVE: 'Reply came from a different slave address',
  HOST_UNREACHABLE: 'Device host is unreachable from the device agent',
  DNS_FAILURE: 'Device host name could not be resolved',
  TCP_CONNECT_REFUSED: 'Device refused the TCP connection',
  TCP_TIMEOUT: 'TCP connection or response timed out',
  MODBUS_EXCEPTION: 'Device answered with a Modbus exception',
  MODBUS_INVALID_RESPONSE: 'Response is not valid Modbus',
  OPCUA_HANDSHAKE_FAILED: 'Endpoint did not complete the OPC UA Hello/Acknowledge handshake',
  OPCUA_SECURITY_MISMATCH: 'Requested security mode/policy is not offered by the server',
  OPCUA_AUTH_FAILED: 'OPC UA session authentication failed',
  OPCUA_SERVER_NOT_RUNNING: 'OPC UA server state is not Running',
} as const;
export type DiagnosticErrorCode = keyof typeof DIAGNOSTIC_ERROR_CODES;

/**
 * Read-only probe: one Modbus read (FC01/02/03/04, at most 4 registers or bits) or one OPC UA variable read
 * (default: ServerStatus.State). When the probe targets a tag, `tag` and the Modbus decoding settings let the
 * agent report the engineering value ("voltage = 231.2 V") instead of raw registers.
 */
export const diagnosticProbeSchema = z.object({
  modbus: z
    .object({
      functionCode: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).default(3),
      address: z.number().int().min(0).max(65_535).default(0),
      quantity: z.number().int().min(1).max(4).default(1),
      format: z.enum(MODBUS_VALUE_FORMATS).optional(),
      wordOrder: z.enum(MODBUS_WORD_ORDERS).default('big'),
      bit: z.number().int().min(0).max(15).optional(),
      scale: z.number().finite().default(1),
      offset: z.number().finite().default(0),
    })
    .strict()
    .refine((m) => m.address + m.quantity - 1 <= 65_535, 'Read beyond address 65535')
    .default({ functionCode: 3, address: 0, quantity: 1, wordOrder: 'big', scale: 1, offset: 0 }),
  opcua: z
    .object({ nodeId: z.string().trim().min(1).max(500).default('ns=0;i=2259') })
    .strict()
    .default({ nodeId: 'ns=0;i=2259' }),
  /** The tag being read, when the probe targets one. */
  tag: z
    .object({ key: codeSchema, name: z.string().trim().min(1).max(120), unit: z.string().trim().max(32).optional() })
    .strict()
    .optional(),
});
export type DiagnosticProbe = z.infer<typeof diagnosticProbeSchema>;

/** Platform → device agent. */
export const diagnosticRequestSchema = z.object({
  requestId: z.uuid(),
  issuedAt: isoTimestampSchema,
  /** The agent must not start the test after this time. */
  expiresAt: isoTimestampSchema,
  /** Device code; absent when the collector tests settings before the device is saved. */
  device: codeSchema.optional(),
  protocol: z.enum(DEVICE_PROTOCOLS),
  config: protocolConfigSchema,
  probe: diagnosticProbeSchema,
});
export type DiagnosticRequest = z.infer<typeof diagnosticRequestSchema>;

const stepKey = z.string().trim().regex(/^[a-z][a-z0-9_.-]{0,47}$/, 'Step keys are lower-case identifiers');
const shortText = (max: number) => z.string().trim().max(max);

/** Device agent → platform. */
export const diagnosticEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('accepted'), requestId: z.uuid(), ts: isoTimestampSchema }),
  z.object({
    type: z.literal('step'),
    requestId: z.uuid(),
    ts: isoTimestampSchema,
    step: z.object({
      key: stepKey,
      label: shortText(120).min(1),
      status: z.enum(DIAGNOSTIC_STEP_STATUSES),
      detail: shortText(500).optional(),
      durationMs: z.number().int().min(0).max(600_000).optional(),
    }),
  }),
  z.object({
    type: z.literal('result'),
    requestId: z.uuid(),
    ts: isoTimestampSchema,
    ok: z.boolean(),
    summary: shortText(500).min(1),
    error: z
      .object({
        code: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/),
        message: shortText(500).min(1),
        hint: shortText(1000).optional(),
      })
      .optional(),
    /** Numeric measurements, e.g. { latencyMs: 12, registers: 1 }. */
    metrics: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,47}$/), z.number().finite()).optional(),
  }),
]);
export type DiagnosticEvent = z.infer<typeof diagnosticEventSchema>;

/**
 * What the test reads. Defaults: the device's first active mapped tag, else holding register 0 (Modbus) or
 * ServerStatus.State (OPC UA).
 */
export const connectionTestTargetSchema = z.union([
  z.object({ tagId: z.uuid('Select a tag') }).strict(),
  z
    .object({
      registerType: z.enum(MODBUS_REGISTER_TYPES),
      address: z.coerce.number().int('Address must be a whole number').min(0, 'Address must be between 0 and 65535').max(65_535, 'Address must be between 0 and 65535'),
    })
    .strict(),
  z.object({ nodeId: z.string().trim().regex(OPCUA_NODE_ID_PATTERN, 'Enter a node ID such as ns=2;s=Line1.Temperature') }).strict(),
]);
export type ConnectionTestTarget = z.infer<typeof connectionTestTargetSchema>;

/**
 * API: start a connection test, either of a saved device (run by the platform collector or by the device's remote
 * agent), or of settings that are not saved yet (run by the platform collector; registers or nodes only).
 */
export const startConnectionTestSchema = z.union([
  z.object({ deviceId: z.uuid(), target: connectionTestTargetSchema.optional() }).strict(),
  z
    .object({
      plantId: z.uuid('Select a plant'),
      protocol: z.enum(DEVICE_PROTOCOLS),
      protocolConfig: protocolConfigSchema,
      target: connectionTestTargetSchema.optional(),
    })
    .strict(),
]);
export type StartConnectionTestInput = z.infer<typeof startConnectionTestSchema>;

export const listConnectionTestsQuerySchema = z.object({
  deviceId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});
export type ListConnectionTestsQuery = z.infer<typeof listConnectionTestsQuerySchema>;

export interface DiagnosticStepDto {
  key: string;
  label: string;
  status: DiagnosticStepStatus;
  detail: string | null;
  durationMs: number | null;
  at: string;
}

export const CONNECTION_TEST_EXECUTORS = ['COLLECTOR', 'AGENT'] as const;
export type ConnectionTestExecutor = (typeof CONNECTION_TEST_EXECUTORS)[number];

export interface ConnectionTestDto {
  id: string;
  plantId: string;
  /** Null for tests of unsaved settings. */
  device: { id: string; code: string } | null;
  /** Who ran the test: the platform collector or the device's remote agent. */
  executedBy: ConnectionTestExecutor;
  protocol: DeviceProtocol;
  config: ProtocolConfig;
  /** What the test reads, e.g. "Tag voltage · Holding register 0 · uint16 · × 0.1" or "ServerStatus.State (ns=0;i=2259)". */
  target: string;
  status: DiagnosticRunStatus;
  steps: DiagnosticStepDto[];
  summary: string | null;
  error: { code: string; message: string; hint: string | null } | null;
  metrics: Record<string, number>;
  requestedBy: { id: string; fullName: string } | null;
  requestedAt: string;
  acceptedAt: string | null;
  finishedAt: string | null;
  expiresAt: string;
}
