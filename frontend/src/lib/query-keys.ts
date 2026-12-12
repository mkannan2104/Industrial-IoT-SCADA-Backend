import type { QueryValue } from './api';

type Params = Record<string, QueryValue> | undefined;

/** Centralised React Query keys; invalidating a root key refreshes every query below it. */
export const qk = {
  me: ['me'] as const,
  dashboard: (plantId?: string) => ['dashboard', plantId ?? 'all'] as const,
  plants: {
    root: ['plants'] as const,
    list: (p?: Params) => ['plants', 'list', p ?? {}] as const,
    detail: (id: string) => ['plants', 'detail', id] as const,
    users: (id: string) => ['plants', 'users', id] as const,
  },
  gateways: {
    root: ['gateways'] as const,
    list: (p?: Params) => ['gateways', 'list', p ?? {}] as const,
    detail: (id: string) => ['gateways', 'detail', id] as const,
    /** Under the gateways root: device, tag and gateway changes that invalidate it refresh the configuration too. */
    config: (id: string) => ['gateways', 'config', id] as const,
  },
  devices: {
    root: ['devices'] as const,
    list: (p?: Params) => ['devices', 'list', p ?? {}] as const,
    detail: (id: string) => ['devices', 'detail', id] as const,
  },
  tags: {
    root: ['tags'] as const,
    list: (p?: Params) => ['tags', 'list', p ?? {}] as const,
    detail: (id: string) => ['tags', 'detail', id] as const,
  },
  connectionTests: {
    root: ['connection-tests'] as const,
    list: (p?: Params) => ['connection-tests', 'list', p ?? {}] as const,
    detail: (id: string) => ['connection-tests', 'detail', id] as const,
  },
  users: {
    root: ['users'] as const,
    list: (p?: Params) => ['users', 'list', p ?? {}] as const,
  },
  audit: (p?: Params) => ['audit', p ?? {}] as const,
  connectivity: (p?: Params) => ['connectivity', p ?? {}] as const,
  latest: (p?: Params) => ['telemetry', 'latest', p ?? {}] as const,
  history: (p?: Params) => ['telemetry', 'history', p ?? {}] as const,
  ingestionStats: ['telemetry', 'ingestion-stats'] as const,
};
