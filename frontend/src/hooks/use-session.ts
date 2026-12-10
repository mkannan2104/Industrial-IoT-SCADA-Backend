'use client';

import { useSyncExternalStore } from 'react';
import { can, type Permission } from '@/lib/permissions';
import { session, type SessionState } from '@/lib/session';

const SERVER_STATE: SessionState = { status: 'loading', accessToken: null, expiresAt: null, user: null };

export function useSession(): SessionState {
  return useSyncExternalStore(session.subscribe, session.getState, () => SERVER_STATE);
}

export function useCan(permission: Permission): boolean {
  return can(useSession().user, permission);
}
