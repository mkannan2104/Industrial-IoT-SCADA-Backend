import { z } from 'zod';
import {
  codeSchema,
  descriptionSchema,
  metadataSchema,
  nameSchema,
  paginationQuerySchema,
  queryBoolean,
} from './common.js';
import { CONNECTIVITY_STATUSES, type ConnectivityStatus } from './enums.js';

export const offlineTimeoutSchema = z.coerce
  .number()
  .int()
  .min(10, 'Must be at least 10 seconds')
  .max(86_400, 'Must be at most 24 hours');

export const createGatewaySchema = z.object({
  plantId: z.uuid('Select a plant'),
  code: codeSchema,
  name: nameSchema,
  description: descriptionSchema.optional(),
  /** Overrides the platform default offline timeout. */
  offlineTimeoutSeconds: offlineTimeoutSchema.optional(),
  metadata: metadataSchema.default({}),
});
export type CreateGatewayInput = z.infer<typeof createGatewaySchema>;

/** Code and plant are immutable: both are embedded in the gateway's MQTT identity and ACL. */
export const updateGatewaySchema = z
  .object({
    name: nameSchema,
    description: descriptionSchema.nullable(),
    offlineTimeoutSeconds: offlineTimeoutSchema.nullable(),
    metadata: metadataSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field');
export type UpdateGatewayInput = z.infer<typeof updateGatewaySchema>;

export const GATEWAY_SORT_FIELDS = ['code', 'name', 'lastSeenAt', 'createdAt'] as const;
export const listGatewaysQuerySchema = paginationQuerySchema.extend({
  plantId: z.uuid().optional(),
  status: z.enum(CONNECTIVITY_STATUSES).optional(),
  isActive: queryBoolean.optional(),
  sortBy: z.enum(GATEWAY_SORT_FIELDS).default('code'),
});
export type ListGatewaysQuery = z.infer<typeof listGatewaysQuerySchema>;

export interface GatewayDto {
  id: string;
  code: string;
  name: string;
  description: string | null;
  plant: { id: string; code: string; name: string };
  status: ConnectivityStatus;
  isActive: boolean;
  lastSeenAt: string | null;
  statusChangedAt: string | null;
  offlineTimeoutSeconds: number | null;
  effectiveOfflineTimeoutSeconds: number;
  metadata: Record<string, string>;
  credentialsIssuedAt: string;
  deviceCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Returned exactly once, on registration or rotation. The secret is never retrievable again. */
export interface GatewayCredentials {
  username: string;
  password: string;
  /** Topic prefix the gateway is allowed to publish under. */
  topicPrefix: string;
  issuedAt: string;
}

export interface GatewayWithCredentials {
  gateway: GatewayDto;
  credentials: GatewayCredentials;
}

export interface ConnectivityEventDto {
  id: string;
  entityType: 'GATEWAY' | 'DEVICE';
  entityId: string;
  fromStatus: ConnectivityStatus;
  toStatus: ConnectivityStatus;
  reason: string;
  occurredAt: string;
}
