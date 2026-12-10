import { HttpException, HttpStatus } from '@nestjs/common';

/** HTTP exception carrying a stable machine-readable error code for the API error envelope. */
export class AppException extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super({ code, message, details }, status);
  }
}

export const Errors = {
  notFound: (entity: string) => new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `${entity} not found`),
  conflict: (message: string, details?: unknown) => new AppException(HttpStatus.CONFLICT, 'CONFLICT', message, details),
  forbidden: (message = 'You do not have access to this resource') =>
    new AppException(HttpStatus.FORBIDDEN, 'FORBIDDEN', message),
  unauthorized: (message = 'Authentication required', code = 'UNAUTHORIZED') =>
    new AppException(HttpStatus.UNAUTHORIZED, code, message),
  validation: (message: string, details?: unknown) =>
    new AppException(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', message, details),
  unprocessable: (code: string, message: string, details?: unknown) =>
    new AppException(HttpStatus.UNPROCESSABLE_ENTITY, code, message, details),
  serviceUnavailable: (code: string, message: string) => new AppException(HttpStatus.SERVICE_UNAVAILABLE, code, message),
};
