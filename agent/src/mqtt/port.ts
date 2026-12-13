import { connect, type IClientOptions } from 'mqtt';
import type { Logger } from '../logger.js';

/** The slice of an MQTT session the agent needs; the real implementation wraps mqtt.js, tests inject a fake. */
export interface MqttPort {
  readonly connected: boolean;
  publish(topic: string, payload: string, options: { qos: 0 | 1; retain?: boolean }): Promise<void>;
  subscribe(topics: readonly string[]): Promise<void>;
  onMessage(handler: (topic: string, payload: Buffer) => void): void;
  /** Fires after every (re)connect. Subscriptions and the online announcement must be redone here. */
  onConnect(handler: () => void): void;
  onOffline(handler: () => void): void;
  /** Credentials rejected by the broker: reconnecting cannot succeed. */
  onFatal(handler: (message: string) => void): void;
  end(): Promise<void>;
}

export interface MqttConnectOptions {
  url: string;
  username: string;
  password: string;
  clientId: string;
  will: { topic: string; payload: string };
  logger: Logger;
}

/** CONNACK reason codes meaning "bad credentials / not authorized" (MQTT 3.1.1: 4, 5; MQTT 5: 134, 135). */
const AUTH_REASON_CODES = new Set([4, 5, 134, 135]);

export function connectMqtt(options: MqttConnectOptions): MqttPort {
  const { logger } = options;
  const clientOptions: IClientOptions = {
    protocolVersion: 5,
    username: options.username,
    password: options.password,
    clientId: options.clientId,
    clean: true,
    keepalive: 30,
    reconnectPeriod: 2000,
    connectTimeout: 15_000,
    resubscribe: false,
    will: { topic: options.will.topic, payload: Buffer.from(options.will.payload), qos: 1, retain: true },
  };
  const client = connect(options.url, clientOptions);
  let fatalHandler: ((message: string) => void) | undefined;
  client.on('error', (error) => {
    const code = 'code' in error && typeof error.code === 'number' ? error.code : undefined;
    if (code !== undefined && AUTH_REASON_CODES.has(code)) {
      fatalHandler?.(`MQTT broker refused the credentials (reason code ${code})`);
      return;
    }
    logger.warn({ err: error.message }, 'MQTT error');
  });
  client.on('reconnect', () => logger.info('reconnecting to MQTT broker'));
  return {
    get connected() {
      return client.connected;
    },
    async publish(topic, payload, o) {
      await client.publishAsync(topic, payload, { qos: o.qos, retain: o.retain ?? false });
    },
    async subscribe(topicList) {
      await client.subscribeAsync([...topicList], { qos: 1 });
    },
    onMessage(handler) {
      client.on('message', (topic, payload) => handler(topic, payload));
    },
    onConnect(handler) {
      client.on('connect', handler);
    },
    onOffline(handler) {
      client.on('close', handler);
    },
    onFatal(handler) {
      fatalHandler = handler;
    },
    async end() {
      await client.endAsync();
    },
  };
}
