import { diagnosticEventSchema, heartbeatPayloadSchema, statusPayloadSchema, telemetryPayloadSchema } from '@industrix/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Agent, type AgentDeps } from './agent.js';
import { systemClock } from './clock.js';
import type { FetchFn } from './config/client.js';
import { parseAgentConfig } from './env.js';
import { silentLogger } from './logger.js';
import { FakeModbusServer } from './testing/fake-modbus-server.js';
import { FakeMqtt } from './testing/fake-mqtt.js';
import { deviceConfig, fakeIo, modbusTag, waitFor } from './testing/fixtures.js';
import { TcpLink } from './modbus/link.js';
import type { MqttConnectOptions } from './mqtt/port.js';

const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });

describe('Agent', () => {
  const server = new FakeModbusServer();
  let agent: Agent | undefined;
  let run: Promise<number> | undefined;

  afterEach(async () => {
    agent?.requestShutdown('test cleanup');
    await run;
    await server.stop();
  });

  function boot(responses: (() => Response | Promise<Response>)[], extra: Partial<AgentDeps> = {}) {
    const mqtt = new FakeMqtt();
    let mqttOptions: MqttConnectOptions | undefined;
    const fetch = vi.fn<FetchFn>(async () => {
      const next = responses.length > 1 ? responses.shift() : responses[0];
      return (next ?? (() => new Response('', { status: 500 })))();
    });
    const connectMqtt = vi.fn<AgentDeps['connectMqtt']>((o: MqttConnectOptions) => {
      mqttOptions = o;
      return mqtt;
    });
    agent = new Agent({
      config: parseAgentConfig({
        INDUSTRIX_API_URL: 'http://api.local:4000',
        INDUSTRIX_MQTT_URL: 'mqtt://broker.local:1883',
        INDUSTRIX_DEVICE_CODE: 'EM-001',
        INDUSTRIX_DEVICE_SECRET: 'top-secret',
        INDUSTRIX_HEARTBEAT_SECONDS: '5',
      }),
      logger: silentLogger(),
      clock: systemClock,
      fetch,
      io: fakeIo({ tcpLink: (host, port) => new TcpLink({ host, port, connectTimeoutMs: 300 }) }),
      connectMqtt,
      version: '9.9.9',
      newClientSuffix: () => 'abc123',
      debounceMs: 10,
      retryBaseMs: 5,
      ...extra,
    });
    run = agent.run();
    return { mqtt, fetch, connectMqtt, options: () => mqttOptions, run: run };
  }

  async function tcpConfig(version: string, address = 0) {
    await server.start();
    return deviceConfig({
      version: version.repeat(16),
      protocolConfig: { host: '127.0.0.1', port: server.port, unitId: 1, timeoutMs: 1000 },
      tags: [modbusTag('voltage', { registerType: 'holding', address }, { pollingIntervalMs: 30 })],
    });
  }

  it('downloads the config, connects with the device identity, announces online and heartbeats', async () => {
    server.holding.set(0, 230);
    const cfg = await tcpConfig('a');
    const t = boot([() => ok(cfg)]);
    await waitFor(() => t.options() !== undefined);
    const o = t.options();
    expect(o).toMatchObject({ url: 'mqtt://broker.local:1883', username: 'EM-001', password: 'top-secret', clientId: 'EM-001-agent-abc123' });
    expect(o?.will).toEqual({ topic: 'industrix/v1/PLANT-1/EM-001/status', payload: '{"state":"offline"}' });
    expect(t.fetch.mock.calls[0]?.[0]).toBe('http://api.local:4000/api/v1/device-config');

    t.mqtt.simulateConnect();
    await waitFor(() => t.mqtt.on('/heartbeat').length > 0);
    expect(t.mqtt.subscriptions[0]).toEqual(['industrix/v1/PLANT-1/EM-001/config', 'industrix/v1/PLANT-1/EM-001/diagnostics/request']);
    const status = t.mqtt.on('/status')[0];
    expect(status).toMatchObject({ qos: 1, retain: true });
    expect(statusPayloadSchema.parse(JSON.parse(status?.payload ?? '')).state).toBe('online');
    const hb = heartbeatPayloadSchema.parse(JSON.parse(t.mqtt.on('/heartbeat')[0]?.payload ?? ''));
    expect(hb.firmwareVersion).toBe('9.9.9');
    expect(hb.uptimeSeconds).toBeGreaterThanOrEqual(0);

    await waitFor(() => t.mqtt.on('/telemetry').length > 0);
    const reading = telemetryPayloadSchema.parse(JSON.parse(t.mqtt.on('/telemetry')[0]?.payload ?? '')).readings[0];
    expect(reading).toMatchObject({ tag: 'voltage', value: 230 });
  });

  it('re-downloads and applies a configuration when a notice carries a new version, ignoring the same version', async () => {
    server.holding.set(0, 1).set(1, 2);
    const v1 = await tcpConfig('a', 0);
    const v2 = await tcpConfig('b', 1);
    const t = boot([() => ok(v1), () => ok(v2)]);
    await waitFor(() => t.options() !== undefined);
    t.mqtt.simulateConnect();
    await waitFor(() => t.mqtt.on('/telemetry').length > 0);
    t.mqtt.deliver('industrix/v1/PLANT-1/EM-001/config', { version: v1.version, changedAt: '2026-12-12T10:00:00.000Z' });
    await new Promise((r) => setTimeout(r, 60));
    expect(t.fetch).toHaveBeenCalledTimes(1);
    t.mqtt.deliver('industrix/v1/PLANT-1/EM-001/config', { version: v2.version, changedAt: '2026-12-12T10:00:00.000Z' });
    await waitFor(() => t.fetch.mock.calls.length === 2);
    t.mqtt.published.length = 0;
    await waitFor(() => t.mqtt.on('/telemetry').some((p) => telemetryPayloadSchema.parse(JSON.parse(p.payload)).readings[0]?.value === 2));
  });

  it('stops polling when the device is deactivated', async () => {
    server.holding.set(0, 1);
    const v1 = await tcpConfig('a');
    const v2 = { ...v1, version: 'c'.repeat(16), isActive: false };
    const t = boot([() => ok(v1), () => ok(v2)]);
    await waitFor(() => t.options() !== undefined);
    t.mqtt.simulateConnect();
    await waitFor(() => t.mqtt.on('/telemetry').length > 0);
    t.mqtt.deliver('industrix/v1/PLANT-1/EM-001/config', { version: v2.version, changedAt: '2026-12-12T10:00:00.000Z' });
    await waitFor(() => t.fetch.mock.calls.length === 2);
    await new Promise((r) => setTimeout(r, 80));
    const count = t.mqtt.on('/telemetry').length;
    await new Promise((r) => setTimeout(r, 100));
    expect(t.mqtt.on('/telemetry').length).toBe(count);
  });

  it('retries the download on network errors and starts once the API is reachable', async () => {
    const cfg = await tcpConfig('a');
    const t = boot([
      () => {
        throw new TypeError('fetch failed');
      },
      () => new Response('', { status: 503 }),
      () => ok(cfg),
    ]);
    await waitFor(() => t.options() !== undefined);
    expect(t.fetch.mock.calls.length).toBe(3);
  });

  it('exits with code 1 on rejected credentials and never connects to MQTT', async () => {
    const t = boot([() => new Response('', { status: 401 })]);
    expect(await t.run).toBe(1);
    expect(t.connectMqtt).not.toHaveBeenCalled();
  });

  it('exits 0 without connecting for MQTT-protocol devices', async () => {
    const t = boot([() => ok(deviceConfig({ protocol: 'MQTT', protocolConfig: {} }))]);
    expect(await t.run).toBe(0);
    expect(t.connectMqtt).not.toHaveBeenCalled();
  });

  it('does not poll an incomplete configuration but stays connected and reports alive', async () => {
    const t = boot([() => ok(deviceConfig({ protocolConfig: null, tags: [modbusTag('voltage', { registerType: 'holding', address: 0 })] }))]);
    await waitFor(() => t.options() !== undefined);
    t.mqtt.simulateConnect();
    await waitFor(() => t.mqtt.on('/heartbeat').length > 0);
    await new Promise((r) => setTimeout(r, 50));
    expect(t.mqtt.on('/telemetry')).toHaveLength(0);
  });

  it('shuts down gracefully: offline status (retained), session closed, exit code 0', async () => {
    const cfg = await tcpConfig('a');
    const t = boot([() => ok(cfg)]);
    await waitFor(() => t.options() !== undefined);
    t.mqtt.simulateConnect();
    await waitFor(() => t.mqtt.on('/telemetry').length > 0);
    agent?.requestShutdown('SIGTERM');
    expect(await t.run).toBe(0);
    const last = t.mqtt.on('/status').at(-1);
    expect(statusPayloadSchema.parse(JSON.parse(last?.payload ?? '')).state).toBe('offline');
    expect(last?.retain).toBe(true);
    expect(t.mqtt.ended).toBe(true);
  });

  it('exits with code 1 when the broker rejects the credentials', async () => {
    const cfg = await tcpConfig('a');
    const t = boot([() => ok(cfg)]);
    await waitFor(() => t.options() !== undefined);
    t.mqtt.simulateFatal('refused');
    expect(await t.run).toBe(1);
  });

  it('runs a connection test requested over MQTT while polling is paused, then resumes polling', async () => {
    server.holding.set(0, 77);
    const cfg = await tcpConfig('a');
    const t = boot([() => ok(cfg)]);
    await waitFor(() => t.options() !== undefined);
    t.mqtt.simulateConnect();
    await waitFor(() => t.mqtt.on('/telemetry').length > 0);
    const now = Date.now();
    t.mqtt.deliver('industrix/v1/PLANT-1/EM-001/diagnostics/request', {
      requestId: '6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f',
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 30_000).toISOString(),
      device: 'EM-001',
      protocol: 'MODBUS_TCP',
      config: { host: '127.0.0.1', port: server.port, unitId: 1, timeoutMs: 300 },
      probe: { modbus: { functionCode: 3, address: 0, quantity: 1 }, tag: { key: 'voltage', name: 'Voltage', unit: 'V' } },
    });
    await waitFor(() => t.mqtt.on('/diagnostics/response').some((p) => diagnosticEventSchema.parse(JSON.parse(p.payload)).type === 'result'));
    const result = diagnosticEventSchema.parse(JSON.parse(t.mqtt.on('/diagnostics/response').at(-1)?.payload ?? ''));
    expect(result).toMatchObject({ type: 'result', ok: true, summary: expect.stringContaining('voltage = 77 V') as unknown });
    t.mqtt.published.length = 0;
    await waitFor(() => t.mqtt.on('/telemetry').length > 0);
  });
});
