import { describe, expect, it, vi } from 'vitest';
import { jsonResponse } from '@/test/render';
import { ApiError } from './api-error';
import { buildQuery, createApiClient } from './api';
import { SessionStore } from './session';

const user = { id: 'u1', email: 'a@b.c', fullName: 'A', role: 'ADMIN' as const, plantIds: null };
const loginBody = (token: string) => ({ data: { accessToken: token, expiresIn: 900, user } });

function setup(refreshOk = true) {
  let refreshCalls = 0;
  let releaseRefresh: () => void = () => undefined;
  const refreshGate = new Promise<void>((r) => (releaseRefresh = r));
  const sessionFetch = vi.fn(async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u.endsWith('/auth/login')) return jsonResponse(200, loginBody('old'));
    if (u.endsWith('/auth/refresh')) {
      refreshCalls++;
      await refreshGate;
      return refreshOk ? jsonResponse(200, loginBody('new')) : jsonResponse(401, { error: { code: 'SESSION_INVALID', message: 'Session expired' } });
    }
    throw new Error(`unexpected ${u}`);
  });
  const store = new SessionStore(sessionFetch as unknown as typeof fetch);
  const apiFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const auth = (init?.headers as Record<string, string>).authorization;
    return auth === 'Bearer new' ? jsonResponse(200, { data: { ok: true } }) : jsonResponse(401, { error: { code: 'TOKEN_INVALID', message: 'Token expired' } });
  });
  const api = createApiClient(store, apiFetch as unknown as typeof fetch);
  return { store, api, apiFetch, refreshCalls: () => refreshCalls, releaseRefresh };
}

describe('buildQuery', () => {
  it('skips empty values and joins arrays', () => {
    expect(buildQuery({ a: 'x', b: undefined, c: '', d: null, e: ['1', '2'], f: 0 })).toBe('?a=x&e=1%2C2&f=0');
    expect(buildQuery({})).toBe('');
  });
});

describe('api client refresh-on-401', () => {
  it('refreshes once for concurrent 401s and retries every request with the new token', async () => {
    vi.useFakeTimers();
    const { store, api, apiFetch, refreshCalls, releaseRefresh } = setup();
    await store.login({ email: 'a@b.c', password: 'x' });

    const pending = Promise.all([api.get('/a'), api.get('/b'), api.get('/c')]);
    await vi.waitFor(() => expect(refreshCalls()).toBe(1));
    releaseRefresh();
    const results = await pending;

    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(refreshCalls()).toBe(1);
    expect(apiFetch).toHaveBeenCalledTimes(6);
    expect(store.token).toBe('new');
    vi.useRealTimers();
  });

  it('throws the original 401 and ends the session when the refresh fails', async () => {
    vi.useFakeTimers();
    const { store, api, releaseRefresh } = setup(false);
    await store.login({ email: 'a@b.c', password: 'x' });
    releaseRefresh();

    const err = await api.get('/a').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(401);
    expect((err as ApiError).code).toBe('TOKEN_INVALID');
    expect(store.getState().status).toBe('anonymous');
    expect(store.token).toBeNull();
    vi.useRealTimers();
  });

  it('maps error envelopes to ApiError with field issues', async () => {
    const store = new SessionStore(vi.fn() as unknown as typeof fetch);
    const api = createApiClient(store, (async () =>
      jsonResponse(400, { error: { code: 'VALIDATION_FAILED', message: 'Invalid', details: [{ path: 'name', message: 'Required' }], requestId: 'r1' } })) as unknown as typeof fetch);
    const err = (await api.post('/plants', {}).catch((e: unknown) => e)) as ApiError;
    expect(err.code).toBe('VALIDATION_FAILED');
    expect(err.fieldIssues).toEqual([{ path: 'name', message: 'Required' }]);
    expect(err.requestId).toBe('r1');
  });
});
