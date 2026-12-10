import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import mqtt, { type IClientOptions, type IPublishPacket, type MqttClient } from 'mqtt';
import { MQTT_SUBSCRIPTIONS } from '@industrix/contracts';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { backoffDelayMs, sleep } from '../../common/utils/backoff.js';
import { MessageRejectedError } from '../telemetry/ingestion-errors.js';
import { IngestionStatsService } from '../telemetry/ingestion-stats.service.js';
import { MqttMessageHandler, type InboundMessage } from './mqtt-message-handler.js';

/** Persistent session lifetime on the broker while the backend is away (bounded by max_queued_messages). */
const SESSION_EXPIRY_SECONDS = 24 * 3600;

/**
 * MQTT subscriber for gateway traffic.
 *
 * Delivery semantics: QoS 1 with a persistent session. mqtt.js only sends PUBACK after `handleMessage`
 * calls back, and it processes one message at a time, so a message is acknowledged only once it has
 * been fully processed (persisted or permanently rejected). This gives at-least-once delivery into the
 * database; duplicates are absorbed by the (tag_id, time) primary key.
 *
 * Backpressure: while the database is unavailable the handler keeps retrying with capped exponential
 * backoff and does not acknowledge, so the broker holds further messages (bounded by its queue limits)
 * instead of this process buffering them in memory.
 */
@Injectable()
export class MqttIngestionService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(MqttIngestionService.name);
  private client: MqttClient | null = null;
  private readonly shutdown = new AbortController();
  private inFlight: Promise<void> | null = null;

  constructor(
    private readonly handler: MqttMessageHandler,
    private readonly stats: IngestionStatsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.mqtt.ingestionEnabled) {
      this.logger.warn('MQTT ingestion is disabled by configuration');
      return;
    }
    this.client = this.connect();
  }

  get connected(): boolean {
    return this.client?.connected ?? false;
  }

  get enabled(): boolean {
    return this.config.mqtt.ingestionEnabled;
  }

  /** Graceful stop: stop retrying, let the current message finish, then close without acknowledging more. */
  async onModuleDestroy(): Promise<void> {
    this.shutdown.abort(new Error('shutdown'));
    await Promise.race([this.inFlight, sleep(5_000)]);
    await this.client?.endAsync(true);
    this.client = null;
  }

  private connect(): MqttClient {
    const options: IClientOptions = {
      clientId: this.config.mqtt.clientId,
      username: this.config.mqtt.username,
      password: this.config.mqtt.password,
      protocolVersion: 5,
      clean: false,
      properties: { sessionExpiryInterval: SESSION_EXPIRY_SECONDS },
      reconnectPeriod: 2_000,
      connectTimeout: 10_000,
      keepalive: 30,
      resubscribe: true,
    };
    const client = mqtt.connect(this.config.mqtt.url, options);

    client.handleMessage = (packet: IPublishPacket, done: (error?: Error) => void) => {
      const msg: InboundMessage = {
        topic: packet.topic,
        payload: Buffer.isBuffer(packet.payload) ? packet.payload : Buffer.from(packet.payload),
        retain: packet.retain,
        receivedAt: new Date(),
      };
      this.inFlight = this.process(msg).then(
        (ack) => {
          this.inFlight = null;
          // Not acknowledging on shutdown leaves the message with the broker for redelivery.
          if (ack) done();
        },
        (err: unknown) => {
          this.inFlight = null;
          // process() handles every expected failure itself; reaching this is a bug. Acknowledge so a
          // single poisoned message cannot stall the whole (sequential) subscription.
          this.logger.error({ err, topic: msg.topic }, 'Unexpected failure in MQTT message processing; message dropped');
          done();
        },
      );
    };

    client.on('connect', (connack) => {
      this.stats.brokerConnected();
      this.logger.log({ sessionPresent: connack.sessionPresent }, 'Connected to MQTT broker');
      client.subscribe([...MQTT_SUBSCRIPTIONS], { qos: 1 }, (err, granted) => {
        if (err) {
          this.logger.error({ err }, 'MQTT subscription failed');
          return;
        }
        const refused = (granted ?? []).filter((g) => g.qos >= 128);
        if (refused.length > 0) this.logger.error({ refused }, 'Broker refused MQTT subscriptions');
      });
    });
    client.on('reconnect', () => this.logger.warn('Reconnecting to MQTT broker'));
    client.on('close', () => this.stats.brokerDisconnected());
    client.on('offline', () => this.logger.warn('MQTT broker unreachable'));
    client.on('error', (err) => {
      this.stats.brokerDisconnected(err.message);
      this.logger.error({ err: err.message }, 'MQTT client error');
    });
    return client;
  }

  /**
   * Processes one message. Returns true when it may be acknowledged (done or permanently rejected)
   * and false when shutting down before it could be processed.
   */
  async process(msg: InboundMessage): Promise<boolean> {
    this.stats.messageReceived();
    for (let attempt = 1; ; attempt++) {
      if (this.shutdown.signal.aborted) return false;
      try {
        const result = await this.handler.handle(msg);
        this.stats.messageProcessed(result);
        return true;
      } catch (err) {
        if (err instanceof MessageRejectedError) {
          this.stats.messageRejected(err.code);
          this.logger.warn({ code: err.code, reason: err.message, details: err.details, topic: msg.topic }, 'MQTT message rejected');
          return true;
        }
        this.stats.messageRetried();
        const delay = backoffDelayMs(attempt);
        this.logger.error({ err, topic: msg.topic, attempt, retryInMs: delay }, 'MQTT message processing failed; retrying');
        try {
          await sleep(delay, this.shutdown.signal);
        } catch {
          // Aborted by shutdown: leave the message unacknowledged for redelivery.
          return false;
        }
      }
    }
  }
}
