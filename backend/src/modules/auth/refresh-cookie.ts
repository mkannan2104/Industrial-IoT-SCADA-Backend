import type { CookieOptions, Request, Response } from 'express';

export const REFRESH_COOKIE = 'ix_refresh';
/** Scoped to the auth routes so the refresh token is never sent with ordinary API calls. */
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

export function refreshCookieOptions(secure: boolean, expires?: Date): CookieOptions {
  return { httpOnly: true, secure, sameSite: 'strict', path: REFRESH_COOKIE_PATH, expires };
}

export function readRefreshCookie(req: Request): string | undefined {
  const value = (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE];
  return typeof value === 'string' && value.length > 0 && value.length < 200 ? value : undefined;
}

export function setRefreshCookie(res: Response, token: string, expires: Date, secure: boolean): void {
  res.cookie(REFRESH_COOKIE, token, refreshCookieOptions(secure, expires));
}

export function clearRefreshCookie(res: Response, secure: boolean): void {
  res.clearCookie(REFRESH_COOKIE, refreshCookieOptions(secure));
}
