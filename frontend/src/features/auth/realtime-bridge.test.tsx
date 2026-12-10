import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

type Status = 'idle' | 'connecting' | 'connected' | 'disconnected';

/** Minimal stand-in for the realtime client: only the status channel matters here. */
const fake = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let status: Status = 'idle';
  return {
    set(next: Status) {
      status = next;
      for (const l of listeners) l();
    },
    realtime: {
      start: () => undefined,
      stop: () => undefined,
      on: () => () => undefined,
      getStatus: () => status,
      onStatus: (l: () => void) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    },
  };
});
vi.mock('@/lib/realtime-client', () => ({ realtime: fake.realtime }));

const { RealtimeBridge } = await import('./realtime-bridge');

describe('RealtimeBridge', () => {
  it('reloads live views after a reconnect, not on the first connect', () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);
    render(
      <QueryClientProvider client={client}>
        <RealtimeBridge />
      </QueryClientProvider>,
    );

    act(() => fake.set('connecting'));
    act(() => fake.set('connected'));
    expect(invalidate).not.toHaveBeenCalled();

    act(() => fake.set('disconnected'));
    act(() => fake.set('connecting'));
    act(() => fake.set('connected'));
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(expect.arrayContaining([['telemetry', 'latest'], ['dashboard'], ['devices'], ['gateways'], ['connectivity']]));

    invalidate.mockClear();
    act(() => fake.set('connected'));
    expect(invalidate).not.toHaveBeenCalled();
  });
});
