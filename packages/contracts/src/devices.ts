import { z } from 'zod';
import {
  codeSchema,
  descriptionSchema,
  nameSchema,
  paginationQuerySchema,
  queryBoolean,
} from './common.js';
import { offlineTimeoutSchema } from './gateways.js';
import {
  CONNECTIVITY_STATUSES,
  DEVICE_PROTOCOLS,
  DEVICE_TYPES,
  type ConnectivityStatus,
  type DeviceProtocol,
  type DeviceType,
} from './enums.js';

/**
 * Protocol-specific addressing that the edge gateway uses to reach the device.
 * Stored for configuration management; the platform never connects to field devices itself.
 */
export const protocolConfigSchema = z
  .record(z.string().trim().min(1).max(64), z.union([z.string().max(256), z.number(), z.boolean()]))
  .refine((m) => Object.keys(m).length <= 32, 'At most 32 protocol settings');

const optionalText = (max: number) => z.string().trim().max(max);

export const createDeviceSchema = z.object({
  gatewayId: z.uuid('Select a gateway'),
  code: codeSchema,
  name: nameSchema,
  description: descriptionSchema.optional(),
  type: z.enum(DEVICE_TYPES),
  protocol: z.enum(DEVICE_PROTOCOLS),
  manufacturer: optionalText(120).optional(),
  model: optionalText(120).optional(),
  serialNumber: optionalText(120).optional(),
  protocolConfig: protocolConfigSchema.default({}),
  offlineTimeoutSeconds: offlineTimeoutSchema.optional(),
});
export type CreateDeviceInput = z.infer<typeof createDeviceSchema>;

/** Device code and gateway are immutable because they are part of the telemetry topic. */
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
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field');
export type UpdateDeviceInput = z.infer<typeof updateDeviceSchema>;

export const DEVICE_SORT_FIELDS = ['code', 'name', 'lastSeenAt', 'createdAt'] as const;
export const listDevicesQuerySchema = paginationQuerySchema.extend({
  plantId: z.uuid().optional(),
  gatewayId: z.uuid().optional(),
  type: z.enum(DEVICE_TYPES).optional(),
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
  protocolConfig: Record<string, string | number | boolean>;
  gateway: { id: string; code: string; name: string };
  plant: { id: string; code: string; name: string };
  status: ConnectivityStatus;
  isActive: boolean;
  lastSeenAt: string | null;
  statusChangedAt: string | null;
  offlineTimeoutSeconds: number | null;
  effectiveOfflineTimeoutSeconds: number;
  tagCount: number;
  createdAt: string;
  updatedAt: string;
}
