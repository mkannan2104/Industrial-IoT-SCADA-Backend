import { z } from 'zod';
import { CODE_PATTERN, codeSchema } from './common.js';
import { DATA_QUALITIES } from './enums.js';

/**
 * MQTT topic namespace. Versioned so the payload contract can evolve without breaking deployed devices.
 * Every device is its own MQTT client (username = device code) and may publish only below its own prefix.
 *
 *   industrix/v1/{plantCode}/{deviceCode}/heartbeat              device heartbeat (QoS 1)
 *   industrix/v1/{plantCode}/{deviceCode}/status                 online/offline, used as Last Will (QoS 1, retained)
 *   industrix/v1/{plantCode}/{deviceCode}/telemetry              device readings (QoS 1)
 *   industrix/v1/{plantCode}/{deviceCode}/diagnostics/request    platform → device connection-test request (QoS 1)
 *   industrix/v1/{plantCode}/{deviceCode}/diagnostics/response   device → platform test progress/result (QoS 1)
 *   industrix/v1/{plantCode}/{deviceCode}/config                 platform → device configuration notice (QoS 1, retained)
 */
export const MQTT_TOPIC_ROOT = 'industrix/v1';

export const MQTT_SUBSCRIPTIONS = [
  `${MQTT_TOPIC_ROOT}/+/+/heartbeat`,
  `${MQTT_TOPIC_ROOT}/+/+/status`,
  `${MQTT_TOPIC_ROOT}/+/+/telemetry`,
  `${MQTT_TOPIC_ROOT}/+/+/diagnostics/response`,
] as const;

export const topics = {
  devicePrefix: (plantCode: string, deviceCode: string) => `${MQTT_TOPIC_ROOT}/${plantCode}/${deviceCode}`,
  heartbeat: (plantCode: string, deviceCode: string) => `${MQTT_TOPIC_ROOT}/${plantCode}/${deviceCode}/heartbeat`,
  status: (plantCode: string, deviceCode: string) => `${MQTT_TOPIC_ROOT}/${plantCode}/${deviceCode}/status`,
  telemetry: (plantCode: string, deviceCode: string) => `${MQTT_TOPIC_ROOT}/${plantCode}/${deviceCode}/telemetry`,
  diagnosticsRequest: (plantCode: string, deviceCode: string) => `${MQTT_TOPIC_ROOT}/${plantCode}/${deviceCode}/diagnostics/request`,
  diagnosticsResponse: (plantCode: string, deviceCode: string) => `${MQTT_TOPIC_ROOT}/${plantCode}/${deviceCode}/diagnostics/response`,
  config: (plantCode: string, deviceCode: string) => `${MQTT_TOPIC_ROOT}/${plantCode}/${deviceCode}/config`,
};

export type ParsedTopic =
  | { kind: 'heartbeat'; plantCode: string; deviceCode: string }
  | { kind: 'status'; plantCode: string; deviceCode: string }
  | { kind: 'telemetry'; plantCode: string; deviceCode: string }
  | { kind: 'diagnostics'; plantCode: string; deviceCode: string };

/** Parses an incoming topic. Returns null for anything outside the documented namespace. */
export function parseTopic(topic: string): ParsedTopic | null {
  const parts = topic.split('/');
  if (parts[0] !== 'industrix' || parts[1] !== 'v1') return null;
  const ids = parts.slice(2, 4);
  if (ids.length !== 2 || !ids.every((p) => p.length >= 2 && p.length <= 64 && CODE_PATTERN.test(p))) return null;
  const leaf = parts[parts.length - 1];
  const base = { plantCode: parts[2]!, deviceCode: parts[3]! };
  if (parts.length === 5 && (leaf === 'heartbeat' || leaf === 'status' || leaf === 'telemetry')) {
    return { kind: leaf, ...base };
  }
  if (parts.length === 6 && parts[4] === 'diagnostics' && leaf === 'response') {
    return { kind: 'diagnostics', ...base };
  }
  return null;
}

/**
 * Platform collector (service account, reads PLATFORM devices directly). It never publishes on device topics: its
 * data has its own namespace, so the platform can accept a device's data only from the side that serves it
 * (PLATFORM devices: collector topics; REMOTE_AGENT devices: the device's own topics).
 *
 *   industrix/collector/v1/{plant}/{device}/telemetry   readings of a PLATFORM device (QoS 1)
 *   industrix/collector/v1/{plant}/{device}/status      equipment link up/down as seen by the collector (QoS 1, not retained)
 *   industrix/collector/v1/status                 online/offline of the collector, Last Will (QoS 1, retained)
 *   industrix/collector/v1/config                 platform → collector configuration notice (QoS 1, retained)
 *   industrix/collector/v1/diagnostics/request    platform → collector connection-test request (QoS 1)
 *   industrix/collector/v1/diagnostics/response   collector → platform test progress/result (QoS 1)
 */
export const COLLECTOR_TOPIC_ROOT = 'industrix/collector/v1';
export const collectorTopics = {
  telemetry: (plantCode: string, deviceCode: string) => `${COLLECTOR_TOPIC_ROOT}/${plantCode}/${deviceCode}/telemetry`,
  deviceStatus: (plantCode: string, deviceCode: string) => `${COLLECTOR_TOPIC_ROOT}/${plantCode}/${deviceCode}/status`,
  status: `${COLLECTOR_TOPIC_ROOT}/status`,
  config: `${COLLECTOR_TOPIC_ROOT}/config`,
  diagnosticsRequest: `${COLLECTOR_TOPIC_ROOT}/diagnostics/request`,
  diagnosticsResponse: `${COLLECTOR_TOPIC_ROOT}/diagnostics/response`,
} as const;

export const COLLECTOR_SUBSCRIPTIONS = [
  `${COLLECTOR_TOPIC_ROOT}/+/+/telemetry`,
  `${COLLECTOR_TOPIC_ROOT}/+/+/status`,
  `${COLLECTOR_TOPIC_ROOT}/status`,
  `${COLLECTOR_TOPIC_ROOT}/diagnostics/response`,
] as const;

export type ParsedCollectorTopic =
  | { kind: 'telemetry' | 'deviceStatus'; plantCode: string; deviceCode: string }
  | { kind: 'collectorStatus' | 'diagnostics' };

/** Parses a topic of the collector namespace. Returns null for anything else. */
export function parseCollectorTopic(topic: string): ParsedCollectorTopic | null {
  if (topic === collectorTopics.status) return { kind: 'collectorStatus' };
  if (topic === collectorTopics.diagnosticsResponse) return { kind: 'diagnostics' };
  const parts = topic.split('/');
  if (parts.length !== 6 || `${parts[0]}/${parts[1]}/${parts[2]}` !== COLLECTOR_TOPIC_ROOT) return null;
  const [plantCode, deviceCode, leaf] = [parts[3]!, parts[4]!, parts[5]];
  if (![plantCode, deviceCode].every((p) => p.length >= 2 && p.length <= 64 && CODE_PATTERN.test(p))) return null;
  if (leaf === 'telemetry') return { kind: 'telemetry', plantCode, deviceCode };
  if (leaf === 'status') return { kind: 'deviceStatus', plantCode, deviceCode };
  return null;
}

/** Equipment link state of a PLATFORM device as seen by the collector. */
export const collectorDeviceStatusSchema = z.object({
  state: z.enum(['online', 'offline']),
  ts: z.iso.datetime({ offset: true }),
  /** Why the link is down, e.g. TCP_CONNECT_REFUSED (a DIAGNOSTIC_ERROR_CODES key or another code). */
  reason: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/).optional(),
});
export type CollectorDeviceStatus = z.infer<typeof collectorDeviceStatusSchema>;

/** GET /api/v1/collector/status: what the platform last heard from its collector. */
export interface CollectorStatusDto {
  state: 'online' | 'offline' | 'unknown';
  since: string | null;
  version: string | null;
}

export const collectorStatusSchema = z.object({
  state: z.enum(['online', 'offline']),
  ts: z.iso.datetime({ offset: true }).optional(),
  /** Collector software version. */
  version: z.string().trim().max(64).optional(),
});
export type CollectorStatus = z.infer<typeof collectorStatusSchema>;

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
  /** Device-generated id, logged for traceability. Idempotency is enforced per (tag, timestamp). */
  messageId: z.string().trim().min(1).max(64).optional(),
  ts: isoTimestampSchema,
  readings: z.array(readingSchema).min(1).max(MAX_READINGS_PER_MESSAGE),
});
export type TelemetryPayload = z.infer<typeof telemetryPayloadSchema>;

export const heartbeatPayloadSchema = z.object({
  ts: isoTimestampSchema,
  uptimeSeconds: z.number().int().min(0).optional(),
  firmwareVersion: z.string().trim().max(64).optional(),
});
export type HeartbeatPayload = z.infer<typeof heartbeatPayloadSchema>;

export const statusPayloadSchema = z.object({
  state: z.enum(['online', 'offline']),
  ts: isoTimestampSchema.optional(),
});
export type StatusPayload = z.infer<typeof statusPayloadSchema>;

/** HTTP ingestion body: the same payload as MQTT. The device is identified by its Basic credentials. */
export const httpTelemetrySchema = telemetryPayloadSchema;
export type HttpTelemetryInput = TelemetryPayload;
