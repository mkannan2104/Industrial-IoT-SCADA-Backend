'use client';

import { useState } from 'react';
import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { ApiError, errorMessage } from '@/lib/api-error';

/**
 * Maps an API error onto a react-hook-form instance: field issues (`details[].path`) become field errors,
 * whatever the status (400 validation issues as well as 409 conflicts such as BUS_CONFLICT, which point at the
 * conflicting setting), anything else becomes a form-level message. Returns the form-level message (or null).
 * `mapPath` can route nested issue paths (e.g. `protocolConfig.baudRate`) to a form field; it runs first and
 * returns null to fall back to matching the first path segment against `knownFields`.
 */
export function applyApiError<T extends FieldValues>(
  err: unknown,
  setError: UseFormSetError<T>,
  knownFields: readonly string[],
  mapPath?: (path: string) => string | null,
): string | null {
  if (err instanceof ApiError) {
    const issues = err.fieldIssues;
    const unmatched: string[] = [];
    for (const issue of issues) {
      const mapped = mapPath?.(issue.path);
      const field = issue.path.split('.')[0] ?? '';
      if (mapped) setError(mapped as Path<T>, { type: 'server', message: issue.message });
      else if (knownFields.includes(field)) setError(field as Path<T>, { type: 'server', message: issue.message });
      else unmatched.push(issue.path ? `${issue.path}: ${issue.message}` : issue.message);
    }
    if (issues.length > 0 && unmatched.length === 0) return null;
    return unmatched.length > 0 ? unmatched.join('; ') : errorMessage(err);
  }
  return errorMessage(err);
}

export function useFormAlert() {
  return useState<string | null>(null);
}
