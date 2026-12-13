import { codeSchema, DATA_COLLECTION_MODES, DEVICE_PROTOCOLS, DEVICE_TYPES, TAG_DATA_TYPES, type DeviceConfigDto } from '@industrix/contracts';
import { z } from 'zod';
import { backoffDelay, sleep } from '../clock.js';
import { errorMessage } from '../errors.js';
import type { Logger } from '../logger.js';

/** Credentials rejected: retrying cannot help. */
const DEVICE_AUTH_HINT = 'Check INDUSTRIX_DEVICE_CODE and INDUSTRIX_DEVICE_SECRET (rotate the credentials in the console if the secret was lost) and that the device is active.';

export class ConfigAuthError extends Error {
  constructor(status: number, hint: string = DEVICE_AUTH_HINT, subject = 'device') {
    super(`The platform rejected the ${subject} credentials (HTTP ${status}). ${hint}`);
    this.name = 'ConfigAuthError';
  }
}

/** Temporary problem (network, server error, unexpected body): retry. */
export class ConfigFetchError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ConfigFetchError';
  }
}

const scalar = z.union([z.string(), z.number(), z.boolean()]);

export const deviceConfigSchema = z.object({
  version: z.string().min(1),
  generatedAt: z.string(),
  plantCode: codeSchema,
  deviceCode: codeSchema,
  name: z.string(),
  /** Platforms that predate collection modes only had agent-served devices. */
  collection: z.enum(DATA_COLLECTION_MODES).default('REMOTE_AGENT'),
  type: z.enum(DEVICE_TYPES),
  protocol: z.enum(DEVICE_PROTOCOLS),
  protocolConfig: z.record(z.string(), scalar).nullable(),
  isActive: z.boolean(),
  tags: z.array(
    z.object({
      key: codeSchema,
      name: z.string(),
      dataType: z.enum(TAG_DATA_TYPES),
      unit: z.string().nullable(),
      pollingIntervalMs: z.number().int().positive(),
      source: z.record(z.string(), scalar).nullable(),
    }),
  ),
});

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface ConfigClientOptions {
  apiUrl: string;
  deviceCode: string;
  deviceSecret: string;
  fetch: FetchFn;
  timeoutMs?: number;
}

export interface BasicGetOptions {
  url: string;
  username: string;
  password: string;
  fetch: FetchFn;
  /** What is downloaded, for messages ("device configuration"). */
  what: string;
  /** Builds the error for 401/403. */
  authError: (status: number) => ConfigAuthError;
  timeoutMs?: number;
  /** API base URL for messages (never contains credentials). */
  apiUrl: string;
}

/** GET with HTTP Basic; returns the body inside the API's `{ data }` envelope (or the bare body). */
export async function basicGetJson(options: BasicGetOptions): Promise<unknown> {
  const authorization = `Basic ${Buffer.from(`${options.username}:${options.password}`).toString('base64')}`;
  let response: Response;
  try {
    response = await options.fetch(options.url, {
      method: 'GET',
      headers: { authorization, accept: 'application/json' },
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
  } catch (error) {
    throw new ConfigFetchError(`Cannot reach the platform API at ${options.apiUrl}: ${errorMessage(error)}`, { cause: error });
  }
  if (response.status === 401 || response.status === 403) throw options.authError(response.status);
  if (!response.ok) throw new ConfigFetchError(`Platform API answered HTTP ${response.status} for the ${options.what}`);
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw new ConfigFetchError('Platform API returned a body that is not JSON', { cause: error });
  }
  const envelope = z.object({ data: z.unknown() }).safeParse(body);
  return envelope.success ? envelope.data.data : body;
}

/** GET {API}/api/v1/device-config with HTTP Basic (device code + secret). The API wraps bodies as `{ data }`. */
export async function fetchDeviceConfig(options: ConfigClientOptions): Promise<DeviceConfigDto> {
  const apiUrl = options.apiUrl.replace(/\/+$/, '');
  const body = await basicGetJson({
    url: `${apiUrl}/api/v1/device-config`,
    apiUrl: options.apiUrl,
    username: options.deviceCode,
    password: options.deviceSecret,
    fetch: options.fetch,
    what: 'device configuration',
    authError: (status) => new ConfigAuthError(status),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  const parsed = deviceConfigSchema.safeParse(body);
  if (!parsed.success) {
    throw new ConfigFetchError(`Device configuration has an unexpected shape: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}

export interface RetryOptions {
  signal: AbortSignal;
  logger: Logger;
  baseMs?: number;
  maxMs?: number;
}

/** Retries transient failures with capped exponential backoff; credential rejection is rethrown immediately. */
export async function fetchWithRetry<T>(fetchOnce: () => Promise<T>, options: RetryOptions & { what?: string }): Promise<T | undefined> {
  for (let attempt = 0; !options.signal.aborted; attempt += 1) {
    try {
      return await fetchOnce();
    } catch (error) {
      if (error instanceof ConfigAuthError) throw error;
      const delay = backoffDelay(attempt, options.baseMs ?? 1000, options.maxMs ?? 60_000);
      options.logger.warn({ err: errorMessage(error), attempt: attempt + 1, retryInMs: delay }, `cannot download the ${options.what ?? 'device configuration'}, retrying`);
      await sleep(delay, options.signal);
    }
  }
  return undefined;
}
