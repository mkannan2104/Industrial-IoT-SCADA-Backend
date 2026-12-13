import type { DeviceConfigDto } from '@industrix/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { silentLogger } from '../logger.js';
import { deviceConfig, modbusTag } from '../testing/fixtures.js';
import { ConfigAuthError, ConfigFetchError, fetchDeviceConfig, fetchWithRetry, type FetchFn } from './client.js';
import { ConfigController } from './controller.js';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const options = (fetch: FetchFn) => ({ apiUrl: 'http://api.local:4000/', deviceCode: 'EM-001', deviceSecret: 'top-secret', fetch });

describe('fetchDeviceConfig', () => {
  it('calls GET /api/v1/device-config with HTTP Basic and unwraps the { data } envelope', async () => {
    const cfg = deviceConfig({ tags: [modbusTag('voltage', { registerType: 'holding', address: 0 })] });
    const fetch = vi.fn<FetchFn>(() => Promise.resolve(ok({ data: cfg })));
    const result = await fetchDeviceConfig(options(fetch));
    expect(result).toEqual(cfg);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('http://api.local:4000/api/v1/device-config');
    expect(init?.method).toBe('GET');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Basic ${Buffer.from('EM-001:top-secret').toString('base64')}`);
    expect(String(url)).not.toContain('top-secret');
  });

  it('accepts a bare (non-enveloped) body too', async () => {
    expect((await fetchDeviceConfig(options(() => Promise.resolve(ok(deviceConfig()))))).deviceCode).toBe('EM-001');
  });

  it('keeps a null protocolConfig and tags without a source', async () => {
    const cfg = deviceConfig({ protocolConfig: null, tags: [{ ...modbusTag('voltage', {}), source: null }] });
    const result = await fetchDeviceConfig(options(() => Promise.resolve(ok({ data: cfg }))));
    expect(result.protocolConfig).toBeNull();
    expect(result.tags[0]?.source).toBeNull();
  });

  it('treats 401 as fatal and never leaks the secret in the message', async () => {
    const error = await fetchDeviceConfig(options(() => Promise.resolve(new Response('no', { status: 401 })))).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigAuthError);
    const message = error instanceof Error ? error.message : '';
    expect(message).not.toContain('top-secret');
    expect(message).toContain('401');
  });

  it('treats network errors, 5xx and malformed bodies as transient', async () => {
    await expect(fetchDeviceConfig(options(() => Promise.reject(new TypeError('fetch failed'))))).rejects.toBeInstanceOf(ConfigFetchError);
    await expect(fetchDeviceConfig(options(() => Promise.resolve(new Response('x', { status: 503 }))))).rejects.toBeInstanceOf(ConfigFetchError);
    await expect(fetchDeviceConfig(options(() => Promise.resolve(ok({ data: { version: 'x' } }))))).rejects.toBeInstanceOf(ConfigFetchError);
    await expect(fetchDeviceConfig(options(() => Promise.resolve(new Response('<html>', { status: 200 }))))).rejects.toBeInstanceOf(ConfigFetchError);
  });
});

describe('fetchWithRetry', () => {
  it('retries transient failures with backoff and returns the first success', async () => {
    const cfg = deviceConfig();
    const once = vi.fn<() => Promise<DeviceConfigDto>>().mockRejectedValueOnce(new ConfigFetchError('down')).mockRejectedValueOnce(new ConfigFetchError('down')).mockResolvedValue(cfg);
    const result = await fetchWithRetry(once, { signal: new AbortController().signal, logger: silentLogger(), baseMs: 1, maxMs: 2 });
    expect(result).toBe(cfg);
    expect(once).toHaveBeenCalledTimes(3);
  });

  it('rethrows credential rejection immediately', async () => {
    const once = vi.fn<() => Promise<DeviceConfigDto>>().mockRejectedValue(new ConfigAuthError(401));
    await expect(fetchWithRetry(once, { signal: new AbortController().signal, logger: silentLogger(), baseMs: 1 })).rejects.toBeInstanceOf(ConfigAuthError);
    expect(once).toHaveBeenCalledTimes(1);
  });

  it('stops retrying when aborted', async () => {
    const abort = new AbortController();
    const once = vi.fn<() => Promise<DeviceConfigDto>>().mockImplementation(() => {
      abort.abort();
      return Promise.reject(new ConfigFetchError('down'));
    });
    expect(await fetchWithRetry(once, { signal: abort.signal, logger: silentLogger(), baseMs: 1 })).toBeUndefined();
  });
});

const notice = (version: string) => Buffer.from(JSON.stringify({ version, changedAt: '2026-12-12T10:00:00.000Z' }));

describe('ConfigController', () => {
  const v1 = deviceConfig({ version: '1'.repeat(16) });
  const v2 = deviceConfig({ version: '2'.repeat(16) });
  let controller: ConfigController<DeviceConfigDto> | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(async () => {
    await controller?.stop();
    vi.useRealTimers();
  });

  function make(download: () => Promise<DeviceConfigDto>, apply = vi.fn<(c: DeviceConfigDto) => Promise<void>>(() => Promise.resolve())) {
    const onAuthFailure = vi.fn<(e: Error) => void>();
    controller = new ConfigController({ download, apply, onAuthFailure, logger: silentLogger(), debounceMs: 100, recheckMs: 300_000 });
    return { controller, apply, onAuthFailure };
  }

  it('ignores a notice whose version equals the running one', async () => {
    const download = vi.fn<() => Promise<DeviceConfigDto>>(() => Promise.resolve(v2));
    const { controller: c } = make(download);
    await c.start(v1);
    c.handleNotice(notice(v1.version));
    await vi.advanceTimersByTimeAsync(1000);
    expect(download).not.toHaveBeenCalled();
  });

  it('debounces bursts of notices into one download and applies the new configuration', async () => {
    const download = vi.fn<() => Promise<DeviceConfigDto>>(() => Promise.resolve(v2));
    const { controller: c, apply } = make(download);
    await c.start(v1);
    c.handleNotice(notice(v2.version));
    c.handleNotice(notice(v2.version));
    c.handleNotice(notice('3'.repeat(16)));
    await vi.advanceTimersByTimeAsync(99);
    expect(download).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50);
    expect(download).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenLastCalledWith(v2);
    expect(c.version).toBe(v2.version);
  });

  it('keeps the running configuration when the download fails, and retries', async () => {
    const download = vi.fn<() => Promise<DeviceConfigDto>>().mockRejectedValueOnce(new ConfigFetchError('down')).mockResolvedValue(v2);
    const { controller: c, apply } = make(download);
    await c.start(v1);
    c.handleNotice(notice(v2.version));
    await vi.advanceTimersByTimeAsync(150);
    expect(apply).toHaveBeenCalledTimes(1); // only the initial one
    expect(c.version).toBe(v1.version);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(apply).toHaveBeenLastCalledWith(v2);
  });

  it('re-checks every 5 minutes and applies only when the version changed', async () => {
    const download = vi.fn<() => Promise<DeviceConfigDto>>().mockResolvedValueOnce(v1).mockResolvedValueOnce(v2);
    const { controller: c, apply } = make(download);
    await c.start(v1);
    await vi.advanceTimersByTimeAsync(300_010);
    expect(download).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('ignores malformed notices', async () => {
    const download = vi.fn<() => Promise<DeviceConfigDto>>(() => Promise.resolve(v2));
    const { controller: c } = make(download);
    await c.start(v1);
    c.handleNotice(Buffer.from('not json'));
    c.handleNotice(Buffer.from('{"version":"zz"}'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(download).not.toHaveBeenCalled();
  });

  it('reports rejected credentials during a refresh', async () => {
    const { controller: c, onAuthFailure } = make(() => Promise.reject(new ConfigAuthError(401)));
    await c.start(v1);
    await c.refresh();
    expect(onAuthFailure).toHaveBeenCalledTimes(1);
  });

  it('applies configurations one at a time', async () => {
    let running = 0;
    let maxRunning = 0;
    let calls = 0;
    const apply = vi.fn<(c: DeviceConfigDto) => Promise<void>>(async () => {
      calls += 1;
      if (calls === 1) return;
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 50));
      running -= 1;
    });
    let n = 1;
    const { controller: c } = make(() => Promise.resolve(deviceConfig({ version: String(++n).repeat(16) })), apply);
    await c.start(v1);
    const a = c.refresh();
    const b = c.refresh();
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all([a, b]);
    expect(maxRunning).toBe(1);
  });
});
