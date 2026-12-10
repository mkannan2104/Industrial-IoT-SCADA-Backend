'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { liveTelemetry } from '@/lib/live-store';
import { realtime } from '@/lib/realtime-client';

export function useRealtimeStatus() {
  return useSyncExternalStore(realtime.onStatus, realtime.getStatus, () => 'idle' as const);
}

/** Keeps the socket joined to the given plant rooms while the component is mounted. */
export function usePlantRooms(plantIds: readonly string[]): void {
  const key = [...plantIds].sort().join(',');
  useEffect(() => {
    const ids = key ? key.split(',') : [];
    const leave = ids.map((id) => realtime.subscribePlant(id));
    return () => leave.forEach((fn) => fn());
  }, [key]);
}

type RealtimeEvents = Parameters<typeof realtime.on>[0];

export function useRealtimeEvent<K extends RealtimeEvents>(event: K, handler: Parameters<typeof realtime.on<K>>[1]): void {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => realtime.on(event, ((payload: never) => (ref.current as (p: never) => void)(payload)) as typeof handler), [event]);
}

/** Re-renders whenever new live readings arrive. */
export function useLiveVersion(): number {
  return useSyncExternalStore(liveTelemetry.subscribe, liveTelemetry.getVersion, () => 0);
}
