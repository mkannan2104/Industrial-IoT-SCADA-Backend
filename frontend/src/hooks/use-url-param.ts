'use client';

import { useSyncExternalStore } from 'react';

const subscribe = (cb: () => void) => {
  window.addEventListener('popstate', cb);
  return () => window.removeEventListener('popstate', cb);
};

/**
 * Reads a query-string parameter without useSearchParams (which would force a Suspense boundary
 * around the whole page). Returns null during server rendering.
 */
export function useUrlParam(name: string): string | null {
  const search = useSyncExternalStore(subscribe, () => window.location.search, () => '');
  return new URLSearchParams(search).get(name);
}

/** Updates query-string parameters in place (no navigation, no history entry). */
export function replaceUrlParams(values: Record<string, string | null | undefined>): void {
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(values)) {
    if (v) url.searchParams.set(k, v);
    else url.searchParams.delete(k);
  }
  window.history.replaceState(window.history.state, '', url);
}
