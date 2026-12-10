import type { DataEnvelope, Paginated } from '@industrix/contracts';
import { ApiError } from './api-error';
import { session, type SessionStore } from './session';

export const API_BASE = '/api/v1';

export type QueryValue = string | number | boolean | null | undefined | string[];

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, QueryValue>;
  signal?: AbortSignal;
}

export function buildQuery(query?: Record<string, QueryValue>): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    params.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

/**
 * Typed API client. Adds the bearer token, and on 401 refreshes the session once (single-flight,
 * shared by concurrent requests) and retries. A failed refresh ends the session.
 */
export function createApiClient(store: SessionStore, fetchImpl: typeof fetch = (...args) => fetch(...args)) {
  async function send(path: string, opts: RequestOptions, token: string | null): Promise<Response> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;
    return fetchImpl(`${API_BASE}${path}${buildQuery(opts.query)}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
      credentials: 'same-origin',
    });
  }

  async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    let res = await send(path, opts, store.token);
    if (res.status === 401) {
      const token = await store.refresh();
      if (!token) throw await ApiError.fromResponse(res);
      res = await send(path, opts, token);
    }
    if (!res.ok) throw await ApiError.fromResponse(res);
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  return {
    request,
    /** Unwraps `{ data }`. */
    get: async <T>(path: string, query?: Record<string, QueryValue>, signal?: AbortSignal) =>
      (await request<DataEnvelope<T>>(path, { query, signal })).data,
    list: <T>(path: string, query?: Record<string, QueryValue>, signal?: AbortSignal) => request<Paginated<T>>(path, { query, signal }),
    post: async <T>(path: string, body?: unknown) => (await request<DataEnvelope<T>>(path, { method: 'POST', body: body ?? {} }))?.data,
    patch: async <T>(path: string, body: unknown) => (await request<DataEnvelope<T>>(path, { method: 'PATCH', body })).data,
    put: async <T>(path: string, body: unknown) => (await request<DataEnvelope<T>>(path, { method: 'PUT', body })).data,
    postNoContent: async (path: string, body?: unknown) => {
      await request<void>(path, { method: 'POST', body: body ?? {} });
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

export const api = createApiClient(session);
