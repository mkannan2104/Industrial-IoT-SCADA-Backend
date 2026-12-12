import mqtt, { type MqttClient } from 'mqtt';
import { topics } from '@industrix/contracts';
import { TEST_MQTT_URL } from './test-env.js';

/** Connects as a provisioned device (username = device code). Rejects when the broker refuses the credentials. */
export function connectDevice(username: string, password: string, opts: { will?: { plantCode: string } } = {}): Promise<MqttClient> {
  return new Promise((resolve, reject) => {
    const client = mqtt.connect(TEST_MQTT_URL, {
      username,
      password,
      clientId: `${username}-${Math.random().toString(16).slice(2, 8)}`,
      reconnectPeriod: 0,
      connectTimeout: 5_000,
      will: opts.will
        ? { topic: topics.status(opts.will.plantCode, username), payload: Buffer.from(JSON.stringify({ state: 'offline' })), qos: 1, retain: true }
        : undefined,
    });
    client.once('connect', () => resolve(client));
    client.once('error', (err) => {
      client.end(true);
      reject(err);
    });
  });
}

export function publish(client: MqttClient, topic: string, payload: unknown): Promise<void> {
  return client.publishAsync(topic, typeof payload === 'string' ? payload : JSON.stringify(payload), { qos: 1 }).then(() => undefined);
}

export const telemetry = (readings: { tag: string; value: number | boolean; ts?: string }[], ts = new Date()) => ({
  messageId: `m-${Math.random().toString(16).slice(2)}`,
  ts: ts.toISOString(),
  readings,
});
