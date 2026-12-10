'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import type { ConnectionTestDto, StartConnectionTestInput } from '@industrix/contracts';
import { usePlantRooms, useRealtimeEvent } from '@/hooks/use-realtime';
import { api } from '@/lib/api';
import { qk } from '@/lib/query-keys';
import { isFinal, newerRun } from './run-state';

/** Polling cadence while a run is open; the socket normally delivers updates sooner. */
export const POLL_INTERVAL_MS = 2_000;

const LIST_KEY = [...qk.connectionTests.root, 'list'] as const;

/**
 * Starts connection tests and tracks which run is shown. `run` posts a new test; `show` displays an existing run
 * (from the history, or the test already running on the gateway).
 */
export function useConnectionTestRunner() {
  const qc = useQueryClient();
  const [testId, setTestId] = useState<string | null>(null);
  const [request, setRequest] = useState<StartConnectionTestInput | null>(null);
  const start = useMutation({
    mutationFn: (req: StartConnectionTestInput) => api.post<ConnectionTestDto>('/connection-tests', req),
  });
  const { mutate, reset } = start;

  const run = useCallback(
    (req: StartConnectionTestInput) => {
      setRequest(req);
      setTestId(null);
      reset();
      // Per-call callbacks only fire for the latest call, so a slow earlier request cannot take over the dialog.
      mutate(req, {
        onSuccess: (dto) => {
          qc.setQueryData<ConnectionTestDto>(qk.connectionTests.detail(dto.id), (old) => newerRun(old, dto));
          setTestId(dto.id);
          void qc.invalidateQueries({ queryKey: LIST_KEY });
        },
      });
    },
    [mutate, reset, qc],
  );

  const show = useCallback(
    (id: string, req?: StartConnectionTestInput | null) => {
      reset();
      setTestId(id);
      if (req !== undefined) setRequest(req);
    },
    [reset],
  );

  return { run, show, testId, request, start };
}

export type ConnectionTestRunner = ReturnType<typeof useConnectionTestRunner>;

/**
 * Live state of one run: socket updates for the plant room plus polling while it is not final, merged so that
 * an older snapshot never replaces a newer one. Updates for other runs are ignored.
 */
export function useLiveConnectionTest(testId: string | null) {
  const qc = useQueryClient();
  const key = qk.connectionTests.detail(testId ?? '');
  const q = useQuery({
    queryKey: key,
    enabled: !!testId,
    queryFn: async ({ signal }) => {
      const fresh = await api.get<ConnectionTestDto>(`/connection-tests/${testId}`, undefined, signal);
      return newerRun(qc.getQueryData<ConnectionTestDto>(key), fresh);
    },
    refetchInterval: (query) => (query.state.data && isFinal(query.state.data.status) ? false : POLL_INTERVAL_MS),
  });
  usePlantRooms(q.data ? [q.data.plantId] : []);
  useRealtimeEvent('connection-test:update', (e) => {
    if (!testId || e.id !== testId) return;
    qc.setQueryData<ConnectionTestDto>(qk.connectionTests.detail(e.id), (old) => newerRun(old, e));
  });

  const final = q.data ? isFinal(q.data.status) : false;
  useEffect(() => {
    if (final) void qc.invalidateQueries({ queryKey: LIST_KEY });
  }, [final, qc]);
  return q;
}
