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

import { parseProtocolConfig, type ProtocolConfig } from './protocols.js';

/**
 * Transport shape of protocol settings. The settings are validated per protocol (see protocols.ts); the edge
 * gateway uses them to reach the device. The platform itself never connects to field devices.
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
}).superRefine(checkProtocolConfig);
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
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field')
  .superRefine(checkProtocolConfig);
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
  /** Validated settings for `protocol`, defaults applied (see protocols.ts). */
  protocolConfig: ProtocolConfig;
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
