import { randomUUID } from 'node:crypto';
import { heartbeatPayloadSchema, statusPayloadSchema, topics, type DeviceConfigDto } from '@industrix/contracts';
import type { Clock } from './clock.js';
import { ConfigAuthError, fetchDeviceConfig, fetchWithRetry, type FetchFn } from './config/client.js';
import { ConfigController } from './config/controller.js';
import { DiagnosticsService } from './diagnostics/service.js';
import type { AgentConfig } from './env.js';
import { errorMessage } from './errors.js';
import type { FieldIo } from './field-io.js';
import type { Logger } from './logger.js';
import type { MqttConnectOptions, MqttPort } from './mqtt/port.js';
import { planRuntime, type PollingRuntime } from './runtime.js';
import { TelemetryPublisher } from './telemetry-publisher.js';

export interface AgentDeps {
  config: AgentConfig;
  logger: Logger;
  clock: Clock;
  fetch: FetchFn;
  io: FieldIo;
  connectMqtt: (options: MqttConnectOptions) => MqttPort;
  /** Agent version, reported as firmwareVersion in heartbeats. */
  version: string;
  /** Unique suffix for the MQTT client id. */
  newClientSuffix?: () => string;
  recheckMs?: number;
  debounceMs?: number;
  retryBaseMs?: number;
}

/** One agent process = one device: downloads its configuration, polls the equipment, publishes over MQTT. */
export class Agent {
  private readonly abort = new AbortController();
  private exitCode = 0;
  private runtime: PollingRuntime | undefined;
  private diagnosticsPaused = false;
  private mqtt: MqttPort | undefined;
  private startedAt = 0;
  private resolveDone: (() => void) | undefined;
  private readonly done = new Promise<void>((resolve) => {
    this.resolveDone = resolve;
  });

  constructor(private readonly deps: AgentDeps) {}

  /** Starts a graceful shutdown. Safe to call repeatedly. */
  requestShutdown(reason: string, exitCode = 0): void {
    if (this.abort.signal.aborted) return;
    this.deps.logger.info({ reason }, 'shutting down');
    this.exitCode = exitCode;
    this.abort.abort();
    this.resolveDone?.();
  }

  /** Runs until shutdown. Resolves with the process exit code. */
  async run(): Promise<number> {
    const { config, logger, clock } = this.deps;
    this.startedAt = clock.now();
    logger.info({ device: config.deviceCode, api: config.apiUrl, version: this.deps.version }, 'industrix agent starting');

    let initial: DeviceConfigDto | undefined;
    try {
      initial = await fetchWithRetry(() => this.download(), { signal: this.abort.signal, logger, baseMs: this.deps.retryBaseMs ?? 1000 });
    } catch (error) {
      logger.fatal({ err: errorMessage(error) }, 'cannot start');
      return 1;
    }
    if (!initial) return this.exitCode;

    if (initial.deviceCode !== config.deviceCode) {
      logger.fatal({ expected: config.deviceCode, received: initial.deviceCode }, 'the platform returned the configuration of another device');
      return 1;
    }
    logger.info({ plant: initial.plantCode, protocol: initial.protocol, active: initial.isActive, tags: initial.tags.length, version: initial.version }, 'device configuration downloaded');
    if (initial.protocol === 'MQTT') {
      logger.info('This device publishes over its own MQTT session (protocol MQTT): the agent has nothing to poll and exits.');
      return 0;
    }

    await this.runConnected(initial);
    return this.exitCode;
  }

  private download(): Promise<DeviceConfigDto> {
    const { config } = this.deps;
    return fetchDeviceConfig({ apiUrl: config.apiUrl, deviceCode: config.deviceCode, deviceSecret: config.deviceSecret, fetch: this.deps.fetch });
  }

  private async runConnected(initial: DeviceConfigDto): Promise<void> {
    const { config, logger, clock } = this.deps;
    const plant = initial.plantCode;
    const statusTopic = topics.status(plant, config.deviceCode);
    const configTopic = topics.config(plant, config.deviceCode);
    const requestTopic = topics.diagnosticsRequest(plant, config.deviceCode);

    const mqtt = this.deps.connectMqtt({
      url: config.mqttUrl,
      username: config.deviceCode,
      password: config.deviceSecret,
      clientId: `${config.deviceCode}-agent-${(this.deps.newClientSuffix ?? (() => randomUUID().slice(0, 8)))()}`,
      will: { topic: statusTopic, payload: JSON.stringify({ state: 'offline' }) },
      logger,
    });
    this.mqtt = mqtt;

    const publisher = new TelemetryPublisher({ mqtt, topic: topics.telemetry(plant, config.deviceCode), clock, logger });
    const diagnostics = new DiagnosticsService({
      mqtt,
      responseTopic: topics.diagnosticsResponse(plant, config.deviceCode),
      accepts: (request) => request.device === config.deviceCode,
      io: this.deps.io,
      clock,
      logger,
      opcUaPassword: config.opcUaPassword,
      acquire: () => this.pausePolling(),
    });
    const controller = new ConfigController({
      download: () => this.download(),
      apply: (next) => this.applyConfig(next, publisher),
      onAuthFailure: (error: ConfigAuthError) => {
        logger.fatal({ err: error.message }, 'credentials rejected');
        this.requestShutdown('credentials rejected', 1);
      },
      logger,
      ...(this.deps.debounceMs === undefined ? {} : { debounceMs: this.deps.debounceMs }),
      recheckMs: this.deps.recheckMs ?? 5 * 60_000,
    });

    mqtt.onMessage((topic, payload) => {
      if (topic === configTopic) controller.handleNotice(payload);
      else if (topic === requestTopic) void diagnostics.handleMessage(payload);
      else logger.debug({ topic }, 'message on an unexpected topic ignored');
    });
    mqtt.onConnect(() => {
      this.announce(mqtt, [configTopic, requestTopic], statusTopic).catch((error: unknown) => {
        logger.error({ err: errorMessage(error) }, 'MQTT session setup failed');
      });
    });
    mqtt.onOffline(() => logger.warn('MQTT connection lost'));
    mqtt.onFatal((message) => {
      logger.fatal({ reason: message }, 'MQTT credentials rejected');
      this.requestShutdown('MQTT credentials rejected', 1);
    });

    await controller.start(initial);
    const heartbeat = setInterval(() => {
      this.publishHeartbeat(mqtt, plant).catch((error: unknown) => {
        logger.warn({ err: errorMessage(error) }, 'heartbeat failed');
      });
    }, config.heartbeatSeconds * 1000);

    await this.done;

    clearInterval(heartbeat);
    await controller.stop();
    await this.stopRuntime();
    await this.goOffline(mqtt, statusTopic);
  }

  private async announce(mqtt: MqttPort, subscribeTo: readonly string[], statusTopic: string): Promise<void> {
    const { logger, clock } = this.deps;
    logger.info('connected to the MQTT broker');
    await mqtt.subscribe(subscribeTo);
    const online = statusPayloadSchema.parse({ state: 'online', ts: new Date(clock.now()).toISOString() });
    await mqtt.publish(statusTopic, JSON.stringify(online), { qos: 1, retain: true });
    await this.publishHeartbeat(mqtt, this.plantOf(statusTopic));
  }

  private plantOf(statusTopic: string): string {
    return statusTopic.split('/')[2] ?? '';
  }

  private async publishHeartbeat(mqtt: MqttPort, plant: string): Promise<void> {
    if (!mqtt.connected) return;
    const { config, clock, version } = this.deps;
    const payload = heartbeatPayloadSchema.parse({
      ts: new Date(clock.now()).toISOString(),
      uptimeSeconds: Math.max(0, Math.floor((clock.now() - this.startedAt) / 1000)),
      firmwareVersion: version,
    });
    await mqtt.publish(topics.heartbeat(plant, config.deviceCode), JSON.stringify(payload), { qos: 1 });
  }

  private async goOffline(mqtt: MqttPort, statusTopic: string): Promise<void> {
    const { logger, clock } = this.deps;
    try {
      if (mqtt.connected) {
        const offline = statusPayloadSchema.parse({ state: 'offline', ts: new Date(clock.now()).toISOString() });
        await mqtt.publish(statusTopic, JSON.stringify(offline), { qos: 1, retain: true });
      }
    } catch (error) {
      logger.warn({ err: errorMessage(error) }, 'could not publish the offline status');
    }
    try {
      await mqtt.end();
    } catch (error) {
      logger.warn({ err: errorMessage(error) }, 'error while closing the MQTT session');
    }
  }

  private async applyConfig(next: DeviceConfigDto, sink: TelemetryPublisher): Promise<void> {
    const { logger, clock } = this.deps;
    await this.stopRuntime();
    if (next.collection === 'PLATFORM') {
      // The platform reads this device itself and accepts its data only from the collector.
      logger.warn('This device is collected by the platform (collection PLATFORM): the agent does not poll it. Switch the device to "Remote agent" in the console to use this agent.');
      return;
    }
    const plan = planRuntime(next, { io: this.deps.io, sink, clock, logger, opcUaPassword: this.deps.config.opcUaPassword });
    if (!plan.runtime) {
      logger.warn({ reason: plan.reason }, 'not polling');
      return;
    }
    plan.runtime.start();
    this.runtime = plan.runtime;
    if (this.diagnosticsPaused) await plan.runtime.pause();
    logger.info({ tags: plan.runtime.tagCount }, 'polling started');
  }

  private async stopRuntime(): Promise<void> {
    const runtime = this.runtime;
    this.runtime = undefined;
    if (!runtime) return;
    try {
      await runtime.stop();
    } catch (error) {
      this.deps.logger.warn({ err: errorMessage(error) }, 'error while stopping the poller');
    }
  }

  private async pausePolling(): Promise<() => void> {
    this.diagnosticsPaused = true;
    await this.runtime?.pause();
    return () => {
      this.diagnosticsPaused = false;
      this.runtime?.resume();
    };
  }
}
