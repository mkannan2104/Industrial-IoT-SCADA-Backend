import { z } from 'zod';
import { CODE_PATTERN, codeSchema } from './common.js';
import { DATA_QUALITIES } from './enums.js';

/**
 * MQTT topic namespace. Versioned so the payload contract can evolve without breaking deployed gateways.
 *
 *   industrix/v1/{plantCode}/{gatewayCode}/heartbeat              gateway heartbeat (QoS 1)
 *   industrix/v1/{plantCode}/{gatewayCode}/status                 online/offline, used as Last Will (QoS 1, retained)
 *   industrix/v1/{plantCode}/{gatewayCode}/{deviceCode}/telemetry device readings (QoS 1)
 *   industrix/v1/{plantCode}/{gatewayCode}/diagnostics/request    platform → gateway connection-test request (QoS 1)
 *   industrix/v1/{plantCode}/{gatewayCode}/diagnostics/response   gateway → platform test progress/result (QoS 1)
 *   industrix/v1/{plantCode}/{gatewayCode}/config                 platform → gateway configuration notice (QoS 1, retained)
 */
export const MQTT_TOPIC_ROOT = 'industrix/v1';

export const MQTT_SUBSCRIPTIONS = [
  `${MQTT_TOPIC_ROOT}/+/+/heartbeat`,
  `${MQTT_TOPIC_ROOT}/+/+/status`,
  `${MQTT_TOPIC_ROOT}/+/+/+/telemetry`,
  `${MQTT_TOPIC_ROOT}/+/+/diagnostics/response`,
] as const;

export const topics = {
  gatewayPrefix: (plantCode: string, gatewayCode: string) => `${MQTT_TOPIC_ROOT}/${plantCode}/${gatewayCode}`,
  heartbeat: (plantCode: string, gatewayCode: string) => `${MQTT_TOPIC_ROOT}/${plantCode}/${gatewayCode}/heartbeat`,
  status: (plantCode: string, gatewayCode: string) => `${MQTT_TOPIC_ROOT}/${plantCode}/${gatewayCode}/status`,
  telemetry: (plantCode: string, gatewayCode: string, deviceCode: string) =>
    `${MQTT_TOPIC_ROOT}/${plantCode}/${gatewayCode}/${deviceCode}/telemetry`,
  diagnosticsRequest: (plantCode: string, gatewayCode: string) => `${MQTT_TOPIC_ROOT}/${plantCode}/${gatewayCode}/diagnostics/request`,
  diagnosticsResponse: (plantCode: string, gatewayCode: string) => `${MQTT_TOPIC_ROOT}/${plantCode}/${gatewayCode}/diagnostics/response`,
  config: (plantCode: string, gatewayCode: string) => `${MQTT_TOPIC_ROOT}/${plantCode}/${gatewayCode}/config`,
};

export type ParsedTopic =
  | { kind: 'heartbeat'; plantCode: string; gatewayCode: string }
  | { kind: 'status'; plantCode: string; gatewayCode: string }
  | { kind: 'telemetry'; plantCode: string; gatewayCode: string; deviceCode: string }
  | { kind: 'diagnostics'; plantCode: string; gatewayCode: string };

/** Parses an incoming topic. Returns null for anything outside the documented namespace. */
export function parseTopic(topic: string): ParsedTopic | null {
  const parts = topic.split('/');
  if (parts[0] !== 'industrix' || parts[1] !== 'v1') return null;
  const ids = parts.slice(2, -1);
  if (!ids.every((p) => p.length >= 2 && p.length <= 64 && CODE_PATTERN.test(p))) return null;
  const leaf = parts[parts.length - 1];
  if (parts.length === 5 && (leaf === 'heartbeat' || leaf === 'status')) {
    return { kind: leaf, plantCode: parts[2]!, gatewayCode: parts[3]! };
  }
  if (parts.length === 6 && parts[4] === 'diagnostics' && leaf === 'response') {
    return { kind: 'diagnostics', plantCode: parts[2]!, gatewayCode: parts[3]! };
  }
  if (parts.length === 6 && leaf === 'telemetry') {
    return { kind: 'telemetry', plantCode: parts[2]!, gatewayCode: parts[3]!, deviceCode: parts[4]! };
  }
  return null;
}

/** ISO-8601 timestamp with an explicit offset ("Z" or "+05:30"); converted to UTC by the backend. */
export const isoTimestampSchema = z.iso.datetime({ offset: true, message: 'Must be an ISO-8601 timestamp with offset' });

export const MAX_READINGS_PER_MESSAGE = 500;
export const MAX_MQTT_PAYLOAD_BYTES = 64 * 1024;

export const readingSchema = z.object({
  tag: codeSchema,
  value: z.union([z.number(), z.boolean()]),
  /** Per-reading sample time; defaults to the message timestamp. */
  ts: isoTimestampSchema.optional(),
  quality: z.enum(DATA_QUALITIES).default('GOOD'),
});
export type ReadingPayload = z.infer<typeof readingSchema>;

export const telemetryPayloadSchema = z.object({
  /** Gateway-generated id, logged for traceability. Idempotency is enforced per (tag, timestamp). */
  messageId: z.string().trim().min(1).max(64).optional(),
  ts: isoTimestampSchema,
  readings: z.array(readingSchema).min(1).max(MAX_READINGS_PER_MESSAGE),
});
export type TelemetryPayload = z.infer<typeof telemetryPayloadSchema>;

export const heartbeatPayloadSchema = z.object({
  ts: isoTimestampSchema,
  uptimeSeconds: z.number().int().min(0).optional(),
  firmwareVersion: z.string().trim().max(64).optional(),
  /** Field-bus link state of each device as seen by the gateway. */
  devices: z
    .array(z.object({ device: codeSchema, connected: z.boolean() }))
    .max(1000)
    .optional(),
});
export type HeartbeatPayload = z.infer<typeof heartbeatPayloadSchema>;

export const statusPayloadSchema = z.object({
  state: z.enum(['online', 'offline']),
  ts: isoTimestampSchema.optional(),
});
export type StatusPayload = z.infer<typeof statusPayloadSchema>;

/** HTTP ingestion body: same payload as MQTT plus the device code that the topic would carry. */
export const httpTelemetrySchema = telemetryPayloadSchema.extend({ device: codeSchema });
export type HttpTelemetryInput = z.infer<typeof httpTelemetrySchema>;
