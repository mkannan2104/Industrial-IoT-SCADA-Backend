import { z } from 'zod';
import { codeSchema } from './common.js';
import { DEVICE_PROTOCOLS, type DeviceProtocol } from './enums.js';
import { isoTimestampSchema } from './mqtt.js';
import { protocolConfigSchema } from './devices.js';
import type { ProtocolConfig } from './protocols.js';

/**
 * Connection tests ("diagnostics") are executed BY THE EDGE GATEWAY, because only the gateway can reach the field
 * network (RS-485 bus, plant LAN). The platform sends a read-only test request over MQTT and the gateway streams
 * progress and a final result back.
 *
 *   industrix/v1/{plant}/{gateway}/diagnostics/request    platform → gateway (QoS 1). The gateway may only subscribe here.
 *   industrix/v1/{plant}/{gateway}/diagnostics/response   gateway → platform (QoS 1): accepted / step / result events
 *
 * Safety: a request can only describe read operations (the probe schema has no write variants). A gateway must
 * refuse anything else and must never write to a device while testing.
 */

export const DIAGNOSTIC_RUN_STATUSES = ['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'TIMED_OUT'] as const;
export type DiagnosticRunStatus = (typeof DIAGNOSTIC_RUN_STATUSES)[number];
export const FINAL_DIAGNOSTIC_STATUSES: readonly DiagnosticRunStatus[] = ['SUCCEEDED', 'FAILED', 'TIMED_OUT'];

export const DIAGNOSTIC_STEP_STATUSES = ['running', 'passed', 'failed', 'skipped'] as const;
export type DiagnosticStepStatus = (typeof DIAGNOSTIC_STEP_STATUSES)[number];

/**
 * Well-known failure codes reported by gateways (others are accepted and shown verbatim).
 * The console maps them to troubleshooting guidance.
 */
export const DIAGNOSTIC_ERROR_CODES = {
  CONFIG_INVALID: 'Protocol settings are incomplete or invalid',
  PROTOCOL_UNSUPPORTED: 'The gateway does not support this protocol or test',
  REQUEST_EXPIRED: 'The request reached the gateway after its deadline',
  GATEWAY_BUSY: 'The gateway is already running a test',
  SERIAL_PORT_NOT_FOUND: 'Serial port does not exist on the gateway',
  SERIAL_PORT_BUSY: 'Serial port is in use by another process',
  SERIAL_PORT_ACCESS_DENIED: 'Gateway has no permission to open the serial port',
  SERIAL_CONFIG_FAILED: 'Serial line settings were rejected by the port driver',
  RS485_NO_RESPONSE: 'No reply from the slave on the RS-485 bus',
  RS485_CRC_ERROR: 'Corrupted frames on the RS-485 bus (CRC errors)',
  RS485_WRONG_SLAVE: 'Reply came from a different slave address',
  HOST_UNREACHABLE: 'Device host is unreachable from the gateway',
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

/** Read-only probe. Modbus: one read of 1–4 registers; OPC UA: read of one variable (default: ServerStatus.State). */
export const diagnosticProbeSchema = z.object({
  modbus: z
    .object({
      functionCode: z.union([z.literal(3), z.literal(4)]).default(3),
      address: z.number().int().min(0).max(65_535).default(0),
      quantity: z.number().int().min(1).max(4).default(1),
    })
    .strict()
    .default({ functionCode: 3, address: 0, quantity: 1 }),
  opcua: z
    .object({ nodeId: z.string().trim().min(1).max(200).default('ns=0;i=2259') })
    .strict()
    .default({ nodeId: 'ns=0;i=2259' }),
});
export type DiagnosticProbe = z.infer<typeof diagnosticProbeSchema>;

/** Platform → gateway. */
export const diagnosticRequestSchema = z.object({
  requestId: z.uuid(),
  issuedAt: isoTimestampSchema,
  /** The gateway must not start the test after this time. */
  expiresAt: isoTimestampSchema,
  /** Device code when testing a saved device; absent when validating settings before the device is saved. */
  device: codeSchema.optional(),
  protocol: z.enum(DEVICE_PROTOCOLS),
  config: protocolConfigSchema,
  probe: diagnosticProbeSchema,
});
export type DiagnosticRequest = z.infer<typeof diagnosticRequestSchema>;

const stepKey = z.string().trim().regex(/^[a-z][a-z0-9_.-]{0,47}$/, 'Step keys are lower-case identifiers');
const shortText = (max: number) => z.string().trim().max(max);

/** Gateway → platform. */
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

/** API: start a connection test. Either a saved device, or unsaved settings on a gateway (test before save). */
export const startConnectionTestSchema = z.union([
  z.object({ deviceId: z.uuid() }).strict(),
  z
    .object({
      gatewayId: z.uuid('Select a gateway'),
      protocol: z.enum(DEVICE_PROTOCOLS),
      protocolConfig: protocolConfigSchema,
    })
    .strict(),
]);
export type StartConnectionTestInput = z.infer<typeof startConnectionTestSchema>;

export const listConnectionTestsQuerySchema = z.object({
  deviceId: z.uuid().optional(),
  gatewayId: z.uuid().optional(),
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

export interface ConnectionTestDto {
  id: string;
  plantId: string;
  gateway: { id: string; code: string };
  /** Null for tests of unsaved settings. */
  device: { id: string; code: string } | null;
  protocol: DeviceProtocol;
  config: ProtocolConfig;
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
