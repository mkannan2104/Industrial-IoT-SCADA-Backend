import { z } from 'zod';
import { codeSchema, descriptionSchema, nameSchema, paginationQuerySchema, queryBoolean } from './common.js';

/**
 * True when the runtime knows the IANA zone, including aliases such as Asia/Kolkata (ICU lists only
 * canonical names in Intl.supportedValuesOf). Intl signals an unknown zone with a RangeError, which is
 * the expected "invalid" outcome here; any other error propagates.
 */
function isKnownTimeZone(tz: string): boolean {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone.length > 0;
  } catch (err) {
    if (err instanceof RangeError) return false;
    throw err;
  }
}

const timezoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isKnownTimeZone, 'Unknown IANA time zone');

export const createPlantSchema = z.object({
  code: codeSchema,
  name: nameSchema,
  description: descriptionSchema.optional(),
  location: z.string().trim().max(200).optional(),
  timezone: timezoneSchema.default('UTC'),
});
export type CreatePlantInput = z.infer<typeof createPlantSchema>;

/** The plant code is part of MQTT topics and gateway ACLs, so it is immutable. */
export const updatePlantSchema = z
  .object({
    name: nameSchema,
    description: descriptionSchema.nullable(),
    location: z.string().trim().max(200).nullable(),
    timezone: timezoneSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field');
export type UpdatePlantInput = z.infer<typeof updatePlantSchema>;

export const setPlantUsersSchema = z.object({ userIds: z.array(z.uuid()).max(1000) });
export type SetPlantUsersInput = z.infer<typeof setPlantUsersSchema>;

export const PLANT_SORT_FIELDS = ['code', 'name', 'createdAt'] as const;
export const listPlantsQuerySchema = paginationQuerySchema.extend({
  isActive: queryBoolean.optional(),
  sortBy: z.enum(PLANT_SORT_FIELDS).default('name'),
});
export type ListPlantsQuery = z.infer<typeof listPlantsQuerySchema>;

export interface PlantDto {
  id: string;
  code: string;
  name: string;
  description: string | null;
  location: string | null;
  timezone: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  counts: { gateways: number; devices: number; users: number };
}

export interface PlantUserDto {
  id: string;
  email: string;
  fullName: string;
  role: 'ADMIN' | 'OPERATOR';
  isActive: boolean;
}
