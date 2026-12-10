import { z } from 'zod';
import type { ConnectivityStatus, DataQuality } from './enums.js';
import type { ConnectionTestDto } from './diagnostics.js';

/** Socket.IO namespace. Clients authenticate with `auth: { token: <access JWT> }` in the handshake. */
export const REALTIME_NAMESPACE = '/realtime';

export const ClientEvents = {
  /** Join a plant room. Ack: RoomAck. */
  PlantSubscribe: 'plant:subscribe',
  /** Leave a plant room. Ack: RoomAck. */
  PlantUnsubscribe: 'plant:unsubscribe',
} as const;

export const ServerEvents = {
  TelemetryUpdate: 'telemetry:update',
  DeviceStatus: 'device:status',
  GatewayStatus: 'gateway:status',
  DashboardSummary: 'dashboard:summary',
  /** Progress and result of a gateway-executed connection test (full run state). */
  ConnectionTest: 'connection-test:update',
  /** Sent right before the server disconnects a socket whose access token expired. */
  AuthExpired: 'auth:expired',
} as const;

export const plantRoomRequestSchema = z.object({ plantId: z.uuid() });
export type PlantRoomRequest = z.infer<typeof plantRoomRequestSchema>;

export type RoomAck = { ok: true; plantId: string } | { ok: false; error: 'INVALID_PAYLOAD' | 'FORBIDDEN' | 'NOT_FOUND' };

export interface LiveReading {
  tagId: string;
  deviceId: string;
  value: number;
  quality: DataQuality;
  /** Sample time (UTC ISO). */
  ts: string;
}

/**
 * Coalesced per plant: at most one reading per tag (the newest) per flush interval.
 * Emitted only after the readings were committed to the database.
 */
export interface TelemetryUpdateEvent {
  plantId: string;
  readings: LiveReading[];
  /** Monotonic per-process sequence, lets clients drop out-of-order batches. */
  seq: number;
  emittedAt: string;
}

export interface ConnectivityChangeEvent {
  plantId: string;
  gatewayId: string;
  status: ConnectivityStatus;
  previousStatus: ConnectivityStatus;
  lastSeenAt: string | null;
  changedAt: string;
  reason: string;
}

export interface DeviceStatusEvent extends ConnectivityChangeEvent {
  deviceId: string;
}

export type GatewayStatusEvent = ConnectivityChangeEvent;

export interface StatusCounts {
  total: number;
  online: number;
  offline: number;
  unknown: number;
}

export interface PlantSummary {
  plantId: string;
  gateways: StatusCounts;
  devices: StatusCounts;
  activeTags: number;
  generatedAt: string;
}

export type DashboardSummaryEvent = PlantSummary;

export interface ServerToClientEvents {
  [ServerEvents.TelemetryUpdate]: (e: TelemetryUpdateEvent) => void;
  [ServerEvents.DeviceStatus]: (e: DeviceStatusEvent) => void;
  [ServerEvents.GatewayStatus]: (e: GatewayStatusEvent) => void;
  [ServerEvents.DashboardSummary]: (e: DashboardSummaryEvent) => void;
  [ServerEvents.ConnectionTest]: (e: ConnectionTestDto) => void;
  [ServerEvents.AuthExpired]: (e: { reason: 'TOKEN_EXPIRED' }) => void;
}

export interface ClientToServerEvents {
  [ClientEvents.PlantSubscribe]: (req: PlantRoomRequest, ack: (res: RoomAck) => void) => void;
  [ClientEvents.PlantUnsubscribe]: (req: PlantRoomRequest, ack: (res: RoomAck) => void) => void;
}
