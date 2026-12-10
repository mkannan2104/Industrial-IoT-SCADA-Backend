import { ArgumentsHost, Catch, HttpException, HttpStatus, Logger, type ExceptionFilter } from '@nestjs/common';
import type { ThrottlerException } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { ApiErrorBody } from '@industrix/contracts';
import { Prisma } from '../../generated/prisma/client.js';
import { AppException } from './app-exception.js';

const STATUS_CODES: Partial<Record<number, string>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE',
};

/**
 * Maps every error to the API error envelope `{ error: { code, message, details?, requestId } }`.
 * Unexpected errors are logged with their stack and returned as an opaque 500.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ApiExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') throw exception;
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { id?: string }>();
    const { status, body } = this.toResponse(exception);
    body.error.requestId = req.id ? String(req.id) : undefined;

    if (status >= 500) {
      this.logger.error(
        { err: exception, requestId: body.error.requestId, method: req.method, url: req.originalUrl },
        'Unhandled request error',
      );
    }
    if (!res.headersSent) res.status(status).json(body);
  }

  private toResponse(exception: unknown): { status: number; body: ApiErrorBody } {
    if (exception instanceof AppException) {
      return {
        status: exception.getStatus(),
        body: { error: { code: exception.code, message: exception.message, details: exception.details } },
      };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse();
      let message = exception.message;
      let details: unknown;
      if (typeof response === 'object' && response !== null) {
        const m = (response as { message?: unknown }).message;
        if (Array.isArray(m)) {
          message = 'Request validation failed';
          details = m;
        } else if (typeof m === 'string') {
          message = m;
        }
      }
      const code = (exception as ThrottlerException).name === 'ThrottlerException' ? 'RATE_LIMITED' : (STATUS_CODES[status] ?? 'HTTP_ERROR');
      return { status, body: { error: { code, message, details } } };
    }
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        return { status: HttpStatus.CONFLICT, body: { error: { code: 'CONFLICT', message: 'A record with the same unique value already exists' } } };
      }
      if (exception.code === 'P2025') {
        return { status: HttpStatus.NOT_FOUND, body: { error: { code: 'NOT_FOUND', message: 'Record not found' } } };
      }
      if (exception.code === 'P2003') {
        return { status: HttpStatus.CONFLICT, body: { error: { code: 'CONFLICT', message: 'Operation violates a reference constraint' } } };
      }
    }
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: { error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } },
    };
  }
}
