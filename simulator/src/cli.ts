/**
 * INDUSTRIX gateway simulator (demo tooling, NOT a production device adapter).
 *
 * Behaves like an edge gateway: authenticates to Mosquitto with its provisioned credentials, registers a
 * retained Last Will on its status topic, publishes heartbeats and energy-meter telemetry with QoS 1, and answers
 * connection-test requests on its diagnostics topic (see diagnostics.ts).
 *
 * Usage: npm run simulator -- [--file path] [--interval 1000] [--heartbeat 10000] [--duration 0]
 *                             [--overvoltage] [--crash-after 0] [--seed n]
 *                             [--field simulated|real] [--fault none|port-missing|port-busy|no-response|crc-error|
 *                                                               wrong-slave|exception|refused|security-mismatch|auth-failed]
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import mqtt, { type MqttClient } from 'mqtt';
import {
  MAX_MQTT_PAYLOAD_BYTES,
  diagnosticRequestSchema,
  topics,
  type DiagnosticEvent,
  type HeartbeatPayload,
  type StatusPayload,
  type TelemetryPayload,
} from '@industrix/contracts';
import { FIELD_FAULTS, FIELD_MODES, runDiagnostic, type FieldFault, type FieldMode } from './diagnostics.js';
import { loadEnvFiles, requireEnv } from './env.js';
import { DEFAULT_GATEWAY_FILE, readGatewayFile, type GatewayFile } from './gateway-file.js';
import { EnergyMeterModel, readingsFor } from './signals.js';

interface Options {
  file: string;
  intervalMs: number;
  heartbeatMs: number;
  durationMs: number;
  crashAfterMs: number;
  overvoltage: boolean;
  seed: number;
  field: FieldMode;
  fault: FieldFault;
}

function oneOf<T extends string>(name: string, raw: string | undefined, allowed: readonly T[], fallback: T): T {
  if (raw === undefined) return fallback;
  const match = allowed.find((a) => a === raw);
  if (!match) throw new Error(`--${name} must be one of: ${allowed.join(', ')}`);
  return match;
}

function positiveInt(name: string, raw: string | undefined, fallback: number, min = 0): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) throw new Error(`--${name} must be an integer >= ${min}`);
  return n;
}

function parseOptions(argv: string[]): Options {
  const { values } = parseArgs({
    args: argv,
    options: {
      file: { type: 'string' },
      interval: { type: 'string' },
      heartbeat: { type: 'string' },
      duration: { type: 'string' },
      'crash-after': { type: 'string' },
      overvoltage: { type: 'boolean', default: false },
      seed: { type: 'string' },
      field: { type: 'string' },
      fault: { type: 'string' },
    },
    strict: true,
  });
  return {
    file: values.file ?? DEFAULT_GATEWAY_FILE,
    intervalMs: positiveInt('interval', values.interval, 1000, 100),
    heartbeatMs: positiveInt('heartbeat', values.heartbeat, 10_000, 1000),
    durationMs: positiveInt('duration', values.duration, 0) * 1000,
    crashAfterMs: positiveInt('crash-after', values['crash-after'], 0) * 1000,
    overvoltage: values.overvoltage,
    seed: positiveInt('seed', values.seed, Date.now() % 2 ** 31),
    field: oneOf('field', values.field, FIELD_MODES, 'simulated'),
    fault: oneOf('fault', values.fault, FIELD_FAULTS, 'none'),
  };
}

const log = (msg: string) => process.stdout.write(`${new Date().toISOString()} ${msg}\n`);

function connect(url: string, gw: GatewayFile): MqttClient {
  const offline: StatusPayload = { state: 'offline' };
  return mqtt.connect(url, {
    username: gw.username,
    password: gw.password,
    clientId: `${gw.gatewayCode}-sim`,
    protocolVersion: 5,
    clean: true,
    reconnectPeriod: 2000,
    // Broker publishes the Last Will ~1.5 × keepalive after the connection silently dies.
    keepalive: 15,
    connectTimeout: 10_000,
    will: { topic: topics.status(gw.plantCode, gw.gatewayCode), payload: Buffer.from(JSON.stringify(offline)), qos: 1, retain: true },
  });
}

async function main(): Promise<void> {
  loadEnvFiles();
  const opts = parseOptions(process.argv.slice(2));
  const gw = readGatewayFile(opts.file);
  const url = requireEnv('SIMULATOR_MQTT_URL');
  const models = new Map(gw.devices.map((d, i) => [d.code, new EnergyMeterModel({ seed: opts.seed + i, overvoltage: opts.overvoltage })]));
  const startedAt = Date.now();
  let sent = 0;

  log(`Connecting ${gw.gatewayCode} (plant ${gw.plantCode}) to ${url} — ${gw.devices.length} device(s), every ${opts.intervalMs} ms`);
  const client = connect(url, gw);
  const publish = (topic: string, payload: unknown, retain = false) =>
    client.publishAsync(topic, JSON.stringify(payload), { qos: 1, retain }).then(
      () => undefined,
      (err: unknown) => log(`Publish to ${topic} failed: ${err instanceof Error ? err.message : String(err)}`),
    );

  client.on('connect', () => {
    log('Connected');
    const online: StatusPayload = { state: 'online', ts: new Date().toISOString() };
    void publish(topics.status(gw.plantCode, gw.gatewayCode), online, true);
  });
  // Connection tests: requests arrive on this gateway's own request topic (the broker lets it subscribe to nothing else).
  const requestTopic = topics.diagnosticsRequest(gw.plantCode, gw.gatewayCode);
  const responseTopic = topics.diagnosticsResponse(gw.plantCode, gw.gatewayCode);
  const emit = async (event: DiagnosticEvent): Promise<void> => {
    await publish(responseTopic, event);
  };
  let testRunning = false;
  client.subscribe(requestTopic, { qos: 1 }, (err) => {
    if (err) log(`Subscribing to ${requestTopic} failed: ${err.message} — connection tests are unavailable`);
    else log(`Answering connection tests (field: ${opts.field}${opts.fault === 'none' ? '' : `, injected fault: ${opts.fault}`})`);
  });
  client.on('message', (topic, payload) => {
    if (topic !== requestTopic) return;
    if (payload.length > MAX_MQTT_PAYLOAD_BYTES) {
      log('Ignored an oversized connection-test request');
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(payload.toString('utf8'));
    } catch {
      // Untrusted input: report and drop, there is no request id to answer.
      log('Ignored a connection-test request that is not valid JSON');
      return;
    }
    const parsed = diagnosticRequestSchema.safeParse(json);
    if (!parsed.success) {
      log(`Ignored an invalid connection-test request: ${parsed.error.issues[0]?.message ?? 'schema violation'}`);
      return;
    }
    const req = parsed.data;
    if (testRunning) {
      void emit({
        type: 'result',
        requestId: req.requestId,
        ts: new Date().toISOString(),
        ok: false,
        summary: 'The gateway is already running a connection test',
        error: { code: 'GATEWAY_BUSY', message: 'Another connection test is in progress on this gateway', hint: 'Wait for it to finish and test again' },
      });
      return;
    }
    testRunning = true;
    log(`Connection test ${req.requestId}: ${req.protocol}${req.device ? ` ${req.device}` : ' (unsaved settings)'}`);
    runDiagnostic(req, { field: opts.field, fault: opts.fault, knownDevices: gw.devices.map((d) => d.code), emit })
      .catch((err: unknown) => log(`Connection test ${req.requestId} crashed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        testRunning = false;
      });
  });

  client.on('reconnect', () => log('Reconnecting…'));
  client.on('error', (err) => log(`MQTT error: ${err.message}`));
  client.on('close', () => log('Connection closed'));

  const heartbeat = setInterval(() => {
    if (!client.connected) return;
    const payload: HeartbeatPayload = {
      ts: new Date().toISOString(),
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      firmwareVersion: 'sim-1.0.0',
      devices: gw.devices.map((d) => ({ device: d.code, connected: true })),
    };
    void publish(topics.heartbeat(gw.plantCode, gw.gatewayCode), payload);
  }, opts.heartbeatMs);

  const telemetry = setInterval(() => {
    // mqtt.js queues QoS 1 messages while disconnected and sends them after reconnecting.
    const now = new Date();
    for (const device of gw.devices) {
      const payload: TelemetryPayload = { messageId: randomUUID(), ts: now.toISOString(), readings: readingsFor(device.tags, models.get(device.code)!.sample(now)) };
      void publish(topics.telemetry(gw.plantCode, gw.gatewayCode, device.code), payload);
    }
    sent += 1;
    if (sent % 30 === 0) log(`Published ${sent} telemetry rounds`);
  }, opts.intervalMs);

  const stop = async (graceful: boolean) => {
    clearInterval(heartbeat);
    clearInterval(telemetry);
    if (graceful) {
      const offline: StatusPayload = { state: 'offline', ts: new Date().toISOString() };
      await publish(topics.status(gw.plantCode, gw.gatewayCode), offline, true);
      await client.endAsync();
      log('Stopped (graceful, status=offline published)');
    } else {
      // Simulates a crash: the connection drops without DISCONNECT, so the broker publishes the Last Will
      // (immediately when the socket closes, or after 1.5 × keepalive if the link silently dies).
      client.stream.destroy();
      await client.endAsync(true);
      log('Crashed (connection dropped without DISCONNECT): the broker publishes the Last Will');
    }
    process.exit(0);
  };

  process.once('SIGINT', () => void stop(true));
  process.once('SIGTERM', () => void stop(true));
  if (opts.durationMs > 0) setTimeout(() => void stop(true), opts.durationMs);
  if (opts.crashAfterMs > 0) setTimeout(() => void stop(false), opts.crashAfterMs);
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
