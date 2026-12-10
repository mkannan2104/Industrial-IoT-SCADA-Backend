import { StandardSchemaValidationPipe } from '@nestjs/common';
import { Errors } from './app-exception.js';

/** Global schema validation pipe producing `VALIDATION_FAILED` with `[{ path, message }]` details. */
export function createValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({
    exceptionFactory: (issues) =>
      Errors.validation(
        'Request validation failed',
        issues.map((i) => ({
          path: (i.path ?? []).map((p) => (typeof p === 'object' && p !== null ? String(p.key) : String(p))).join('.'),
          message: i.message,
        })),
      ),
  });
}
