/** Converts blank strings to null (for PATCH payloads that clear optional fields). */
export function blanksToNull<T extends Record<string, unknown>>(values: T): T {
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' && v.trim() === '' ? null : v])) as T;
}

/** Removes blank strings (for create payloads where optional fields are simply omitted). */
export function dropBlanks<T extends Record<string, unknown>>(values: T): T {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => !(typeof v === 'string' && v.trim() === ''))) as T;
}

/** Number input helper for react-hook-form: empty input becomes undefined instead of NaN. */
export const numberInput = { setValueAs: (v: unknown) => (v === '' || v === null || v === undefined ? undefined : Number(v)) };
