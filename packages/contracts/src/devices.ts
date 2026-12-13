import { z } from 'zod';
import {
  codeSchema,
  descriptionSchema,
  metadataSchema,
  nameSchema,
  paginationQuerySchema,
  queryBoolean,
} from './common.js';
import {
  CONNECTIVITY_STATUSES,
  DATA_COLLECTION_MODES,
  DEVICE_PROTOCOLS,
  DEVICE_TYPES,
  DEVICE_TYPE_PROTOCOLS,
  PROTOCOL_LABELS,
  protocolSupportedByType,
  type ConnectivityStatus,
  type DataCollectionMode,
  type DeviceProtocol,
  type DeviceType,
} from './enums.js';

export const offlineTimeoutSchema = z.coerce
  .number()
  .int()
  .min(10, 'Must be at least 10 seconds')
  .max(86_400, 'Must be at most 24 hours');

import { parseProtocolConfig, type ProtocolConfig } from './protocols.js';

/**
 * Transport shape of protocol settings. The settings are validated per protocol (see protocols.ts); the device's
 * agent uses them to reach the equipment. The platform itself never connects to field devices.
 */
export const protocolConfigSchema = z
  .record(z.string().trim().min(1).max(64), z.union([z.string().max(256), z.number(), z.boolean()]))
  .refine((m) => Object.keys(m).length <= 32, 'At most 32 protocol settings');

const optionalText = (max: number) => z.string().trim().max(max);

/** Reports protocol-specific problems at `protocolConfig.<field>` so forms can show them next to the input. */
function checkProtocolConfig(v: { protocol?: DeviceProtocol; protocolConfig?: unknown }, ctx: z.RefinementCtx): void {
  if (!v.protocol || v.protocolConfig === undefined) return;
  const result = parseProtocolConfig(v.protocol, v.protocolConfig);
  if (result.success) return;
  for (const issue of result.issues) {
    ctx.addIssue({ code: 'custom', path: ['protocolConfig', ...(issue.path ? issue.path.split('.') : [])], message: issue.message });
  }
}

/** The protocol must be one of those offered for the device type. */
function checkProtocolForType(v: { type?: DeviceType; protocol?: DeviceProtocol }, ctx: z.RefinementCtx): void {
  if (!v.type || !v.protocol || protocolSupportedByType(v.type, v.protocol)) return;
  const offered = DEVICE_TYPE_PROTOCOLS[v.type].map((p) => PROTOCOL_LABELS[p]).join(', ');
  ctx.addIssue({ code: 'custom', path: ['protocol'], message: `${v.type === 'PLC' ? 'PLCs' : v.type === 'SENSOR' ? 'Sensors' : 'Energy meters'} support: ${offered}` });
}

export const createDeviceSchema = z.object({
  plantId: z.uuid('Select a plant'),
  /** Globally unique; part of the device's MQTT topics (and its MQTT username with a remote agent). Immutable. */
  code: codeSchema,
  name: nameSchema,
  description: descriptionSchema.optional(),
  type: z.enum(DEVICE_TYPES),
  protocol: z.enum(DEVICE_PROTOCOLS),
  manufacturer: optionalText(120).optional(),
  model: optionalText(120).optional(),
  serialNumber: optionalText(120).optional(),
  protocolConfig: protocolConfigSchema.default({}),
  /** Who reads the equipment; the platform collector unless the device is out of the server's reach. */
  collection: z.enum(DATA_COLLECTION_MODES).default('PLATFORM'),
  /** Overrides the platform default offline timeout. */
  offlineTimeoutSeconds: offlineTimeoutSchema.optional(),
  /** Operator-maintained notes (location, panel, firmware...). String values only. */
  metadata: metadataSchema.default({}),
}).superRefine(checkProtocolForType).superRefine(checkProtocolConfig);
export type CreateDeviceInput = z.infer<typeof createDeviceSchema>;

/**
 * Device code and plant are immutable because they are part of the device's MQTT topics. The collection mode is
 * changed with POST /devices/:id/collection (it issues or revokes credentials).
 */
export const updateDeviceSchema = z
  .object({
    name: nameSchema,
    description: descriptionSchema.nullable(),
    type: z.enum(DEVICE_TYPES),
    protocol: z.enum(DEVICE_PROTOCOLS),
    manufacturer: optionalText(120).nullable(),
    model: optionalText(120).nullable(),
    serialNumber: optionalText(120).nullable(),
    protocolConfig: protocolConfigSchema,
    offlineTimeoutSeconds: offlineTimeoutSchema.nullable(),
    metadata: metadataSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field')
  .superRefine(checkProtocolForType)
  .superRefine(checkProtocolConfig);
export type UpdateDeviceInput = z.infer<typeof updateDeviceSchema>;

export const changeCollectionSchema = z.object({ collection: z.enum(DATA_COLLECTION_MODES) }).strict();
export type ChangeCollectionInput = z.infer<typeof changeCollectionSchema>;

export const DEVICE_SORT_FIELDS = ['code', 'name', 'lastSeenAt', 'createdAt'] as const;
export const listDevicesQuerySchema = paginationQuerySchema.extend({
  plantId: z.uuid().optional(),
  type: z.enum(DEVICE_TYPES).optional(),
  protocol: z.enum(DEVICE_PROTOCOLS).optional(),
  collection: z.enum(DATA_COLLECTION_MODES).optional(),
  status: z.enum(CONNECTIVITY_STATUSES).optional(),
  isActive: queryBoolean.optional(),
  sortBy: z.enum(DEVICE_SORT_FIELDS).default('code'),
});
export type ListDevicesQuery = z.infer<typeof listDevicesQuerySchema>;

export interface DeviceDto {
  id: string;
  code: string;
  name: string;
  description: string | null;
  type: DeviceType;
  protocol: DeviceProtocol;
  manufacturer: string | null;
  model: string | null;
  serialNumber: string | null;
  /** Validated settings for `protocol`, defaults applied (see protocols.ts). */
  protocolConfig: ProtocolConfig;
  collection: DataCollectionMode;
  plant: { id: string; code: string; name: string };
  status: ConnectivityStatus;
  isActive: boolean;
  lastSeenAt: string | null;
  statusChangedAt: string | null;
  offlineTimeoutSeconds: number | null;
  effectiveOfflineTimeoutSeconds: number;
  metadata: Record<string, string>;
  /** Only remote-agent devices have credentials. */
  credentialsIssuedAt: string | null;
  tagCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Remote-agent credentials, returned exactly once (creation, switch to REMOTE_AGENT, rotation). Never retrievable again. */
export interface DeviceCredentials {
  username: string;
  password: string;
  /** Topic prefix the device is allowed to publish under. */
  topicPrefix: string;
  issuedAt: string;
}

export interface DeviceWithCredentials {
  device: DeviceDto;
  credentials: DeviceCredentials;
}

/** POST /devices and POST /devices/:id/collection: credentials are issued only for REMOTE_AGENT devices. */
export interface DeviceSaveResult {
  device: DeviceDto;
  credentials: DeviceCredentials | null;
}

export interface ConnectivityEventDto {
  id: string;
  entityType: 'DEVICE';
  entityId: string;
  fromStatus: ConnectivityStatus;
  toStatus: ConnectivityStatus;
  reason: string;
  occurredAt: string;
}
