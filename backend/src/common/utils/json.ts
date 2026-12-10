import type { Prisma } from '../../generated/prisma/client.js';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Narrows a JSON column to an object; anything else becomes an empty object. */
export function jsonObject(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

/** Keeps only string values of a JSON object column. */
export function stringRecord(value: Prisma.JsonValue): Record<string, string> {
  return Object.fromEntries(Object.entries(jsonObject(value)).filter((e): e is [string, string] => typeof e[1] === 'string'));
}

export type Primitive = string | number | boolean;

/** Keeps only primitive values of a JSON object column. */
export function primitiveRecord(value: Prisma.JsonValue): Record<string, Primitive> {
  return Object.fromEntries(
    Object.entries(jsonObject(value)).filter(
      (e): e is [string, Primitive] => typeof e[1] === 'string' || typeof e[1] === 'number' || typeof e[1] === 'boolean',
    ),
  );
}

/** Human-readable rendering of a JSON value for display. */
export function displayValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}
