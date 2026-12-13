import type { DeviceConfigDto } from '@industrix/contracts';
import { z } from 'zod';
import { basicGetJson, ConfigAuthError, ConfigFetchError, deviceConfigSchema, type FetchFn } from '../config/client.js';

/** What the collector runs: the platform's CollectorConfigDto, with device entries that failed validation set aside. */
export interface CollectorRunConfig {
  version: string;
  generatedAt: string;
  devices: DeviceConfigDto[];
  /** Device entries that do not match the schema (reported, not polled). */
  rejected: { deviceCode: string | undefined; reason: string }[];
}

const collectorConfigSchema = z.object({
  version: z.string().min(1),
  generatedAt: z.string(),
  devices: z.array(z.unknown()),
});

export interface CollectorConfigClientOptions {
  apiUrl: string;
  username: string;
  password: string;
  fetch: FetchFn;
  timeoutMs?: number;
}

export class CollectorAuthError extends ConfigAuthError {
  constructor(status: number) {
    super(status, 'Check COLLECTOR_USERNAME and COLLECTOR_PASSWORD: they must match the collector account configured in the backend.', 'collector');
    this.name = 'CollectorAuthError';
  }
}

/**
 * GET {API}/api/v1/collector/config with HTTP Basic (collector account). One malformed device entry does not stop the
 * others: it is set aside and reported.
 */
export async function fetchCollectorConfig(options: CollectorConfigClientOptions): Promise<CollectorRunConfig> {
  const body = await basicGetJson({
    url: `${options.apiUrl.replace(/\/+$/, '')}/api/v1/collector/config`,
    apiUrl: options.apiUrl,
    username: options.username,
    password: options.password,
    fetch: options.fetch,
    what: 'collector configuration',
    authError: (status) => new CollectorAuthError(status),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  const parsed = collectorConfigSchema.safeParse(body);
  if (!parsed.success) {
    throw new ConfigFetchError(`Collector configuration has an unexpected shape: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const devices: DeviceConfigDto[] = [];
  const rejected: CollectorRunConfig['rejected'] = [];
  for (const entry of parsed.data.devices) {
    const device = deviceConfigSchema.safeParse(entry);
    if (device.success) {
      devices.push(device.data);
      continue;
    }
    const code = z.object({ deviceCode: z.string() }).safeParse(entry);
    rejected.push({
      deviceCode: code.success ? code.data.deviceCode : undefined,
      reason: device.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    });
  }
  return { version: parsed.data.version, generatedAt: parsed.data.generatedAt, devices, rejected };
}
