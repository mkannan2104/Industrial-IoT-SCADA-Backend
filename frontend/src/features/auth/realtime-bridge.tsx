'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { DashboardSummaryDto } from '@industrix/contracts';
import { useRealtimeEvent } from '@/hooks/use-realtime';
import { qk } from '@/lib/query-keys';
import { realtime } from '@/lib/realtime-client';
import { mergePlantSummary } from '../dashboard/merge';

/**
 * Starts the socket for the signed-in session and turns realtime events into cache updates:
 * status changes refresh the affected views, plant summaries are merged into the cached overview.
 */
export function RealtimeBridge() {
  const qc = useQueryClient();

  useEffect(() => {
    realtime.start();
    return () => realtime.stop();
  }, []);

  // Events emitted while the socket was down are not replayed: after a reconnect, reload the views that
  // live events normally keep current, then continue applying events on top.
  useEffect(() => {
    let missedEvents = false;
    return realtime.onStatus(() => {
      const status = realtime.getStatus();
      if (status === 'disconnected') {
        missedEvents = true;
      } else if (status === 'connected' && missedEvents) {
        missedEvents = false;
        for (const queryKey of [['telemetry', 'latest'], ['dashboard'], qk.devices.root, qk.gateways.root, ['connectivity']]) {
          void qc.invalidateQueries({ queryKey });
        }
      }
    });
  }, [qc]);

  useRealtimeEvent('device:status', () => {
    void qc.invalidateQueries({ queryKey: qk.devices.root });
    void qc.invalidateQueries({ queryKey: ['telemetry', 'latest'] });
    void qc.invalidateQueries({ queryKey: ['connectivity'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  });
  useRealtimeEvent('gateway:status', () => {
    void qc.invalidateQueries({ queryKey: qk.gateways.root });
    void qc.invalidateQueries({ queryKey: ['connectivity'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  });
  useRealtimeEvent('dashboard:summary', (summary) => {
    qc.setQueriesData<DashboardSummaryDto>({ queryKey: ['dashboard'] }, (old) => (old ? mergePlantSummary(old, summary) : old));
  });
  return null;
}
