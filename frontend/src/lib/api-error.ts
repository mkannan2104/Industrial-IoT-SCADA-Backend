import type { ApiErrorBody } from '@industrix/contracts';

export interface FieldIssue {
  path: string;
  message: string;
}

/** Error raised for any non-2xx API response, carrying the backend's error envelope. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Field-level validation issues (`details: [{ path, message }]`), if any. */
  get fieldIssues(): FieldIssue[] {
    if (!Array.isArray(this.details)) return [];
    return this.details.filter(
      (d): d is FieldIssue => typeof d === 'object' && d !== null && typeof (d as FieldIssue).path === 'string' && typeof (d as FieldIssue).message === 'string',
    );
  }

  static async fromResponse(res: Response): Promise<ApiError> {
    let body: Partial<ApiErrorBody> | null = null;
    try {
      body = (await res.json()) as Partial<ApiErrorBody>;
    } catch {
      body = null;
    }
    const e = body?.error;
    return new ApiError(res.status, e?.code ?? `HTTP_${res.status}`, e?.message ?? res.statusText ?? 'Request failed', e?.details, e?.requestId);
  }
}

/** Codes whose backend message is replaced with wording meant for operators. */
const FRIENDLY: Record<string, string> = {
  INVALID_CREDENTIALS: 'Email or password is incorrect.',
  RATE_LIMITED: 'Too many attempts. Wait a minute and try again.',
  SESSION_INVALID: 'Your session has ended. Sign in again.',
  TOKEN_INVALID: 'Your session has ended. Sign in again.',
  FORBIDDEN: 'You do not have permission to do this.',
  BROKER_UNAVAILABLE: 'The MQTT broker is unavailable, so gateway credentials could not be changed. Try again shortly.',
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (FRIENDLY[err.code]) return FRIENDLY[err.code]!;
    if (err.status >= 500) return `The server could not complete the request${err.requestId ? ` (request ${err.requestId})` : ''}.`;
    return err.message;
  }
  // fetch() rejects with a TypeError when the network or proxy is unreachable.
  if (err instanceof TypeError) return 'Cannot reach the server. Check your connection and try again.';
  if (err instanceof Error) return err.message;
  return 'Something went wrong';
}
