import { z } from 'zod';

/**
 * Readable message for a missing value, everywhere a schema does not define its own ("This field is required"
 * instead of "Invalid input: expected string, received undefined"). Schema-level messages take precedence.
 */
z.config({
  customError: (issue) =>
    issue.input === undefined && (issue.code === 'invalid_type' || issue.code === 'invalid_value') ? 'This field is required' : undefined,
});

/** Human-readable identifier used in MQTT topics: letters, digits, `_` and `-`. */
export const CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export const codeSchema = z
  .string()
  .trim()
  .min(2, 'Must be at least 2 characters')
  .max(64, 'Must be at most 64 characters')
  .regex(CODE_PATTERN, 'Use letters, digits, "-" or "_" (no spaces)');

export const nameSchema = z.string().trim().min(1, 'Required').max(120, 'Must be at most 120 characters');
export const descriptionSchema = z.string().trim().max(1000, 'Must be at most 1000 characters');
export const uuidSchema = z.uuid();
export const idParamSchema = z.uuid({ message: 'Invalid id' });

export const SORT_ORDERS = ['asc', 'desc'] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

/** Query-string boolean: accepts true/false/1/0. */
export const queryBoolean = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(120).optional(),
  sortOrder: z.enum(SORT_ORDERS).default('asc'),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface Paginated<T> {
  data: T[];
  meta: PageMeta;
}

export interface DataEnvelope<T> {
  data: T;
}

export interface ApiErrorBody {
  error: {
    /** Stable machine-readable code, e.g. VALIDATION_FAILED, NOT_FOUND. */
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

/** Free-form string metadata (firmware version, IP address, ...). Bounded to keep rows small. */
export const metadataSchema = z
  .record(z.string().trim().min(1).max(64), z.string().max(256))
  .refine((m) => Object.keys(m).length <= 32, 'At most 32 metadata entries');
