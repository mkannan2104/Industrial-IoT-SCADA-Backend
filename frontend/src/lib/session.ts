import type { AuthUser, LoginInput, LoginResponse } from '@industrix/contracts';
import { ApiError } from './api-error';

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous';

export interface SessionState {
  status: SessionStatus;
  accessToken: string | null;
  /** Epoch ms at which the access token expires. */
  expiresAt: number | null;
  user: AuthUser | null;
}

type Listener = (state: SessionState) => void;

const AUTH_BASE = '/api/v1/auth';
/** Refresh this long before the access token expires. */
const REFRESH_MARGIN_MS = 60_000;

/**
 * In-memory session. The access token never touches storage; the refresh token lives in an httpOnly
 * cookie scoped to /api/v1/auth. Concurrent refresh requests share one in-flight call (single-flight).
 */
export class SessionStore {
  private state: SessionState = { status: 'loading', accessToken: null, expiresAt: null, user: null };
  private readonly listeners = new Set<Listener>();
  private refreshing: Promise<string | null> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly fetchImpl: typeof fetch = (...args) => fetch(...args)) {}

  getState = (): SessionState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get token(): string | null {
    return this.state.accessToken;
  }

  async login(input: LoginInput): Promise<AuthUser> {
    const res = await this.fetchImpl(`${AUTH_BASE}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(input),
    });
    if (!res.ok) throw await ApiError.fromResponse(res);
    const { data } = (await res.json()) as { data: LoginResponse };
    this.apply(data);
    return data.user;
  }

  /** Exchanges the refresh cookie for a new access token. Returns null when the session is gone. */
  refresh(): Promise<string | null> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        const res = await this.fetchImpl(`${AUTH_BASE}/refresh`, { method: 'POST', credentials: 'same-origin' });
        if (!res.ok) {
          this.clear();
          return null;
        }
        const { data } = (await res.json()) as { data: LoginResponse };
        this.apply(data);
        return data.accessToken;
      } catch {
        // Network failure: keep the current state so a later attempt can succeed; report no token.
        if (this.state.status === 'loading') this.clear();
        return null;
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  async logout(): Promise<void> {
    try {
      await this.fetchImpl(`${AUTH_BASE}/logout`, { method: 'POST', credentials: 'same-origin' });
    } finally {
      this.clear();
    }
  }

  setUser(user: AuthUser): void {
    this.set({ ...this.state, user });
  }

  clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.set({ status: 'anonymous', accessToken: null, expiresAt: null, user: null });
  }

  private apply(data: LoginResponse): void {
    const expiresAt = Date.now() + data.expiresIn * 1000;
    this.set({ status: 'authenticated', accessToken: data.accessToken, expiresAt, user: data.user });
    if (this.timer) clearTimeout(this.timer);
    const delay = Math.max(5_000, expiresAt - Date.now() - REFRESH_MARGIN_MS);
    this.timer = setTimeout(() => void this.refresh(), delay);
  }

  private set(next: SessionState): void {
    this.state = next;
    for (const l of this.listeners) l(next);
  }
}

export const session = new SessionStore();
