import type { MqttPort } from '../mqtt/port.js';

export interface Published {
  topic: string;
  payload: string;
  qos: 0 | 1;
  retain: boolean;
}

export class FakeMqtt implements MqttPort {
  connected = false;
  readonly published: Published[] = [];
  readonly subscriptions: string[][] = [];
  ended = false;
  failPublish = false;
  private messageHandlers: ((topic: string, payload: Buffer) => void)[] = [];
  private connectHandlers: (() => void)[] = [];
  private offlineHandlers: (() => void)[] = [];
  private fatalHandlers: ((message: string) => void)[] = [];

  publish(topic: string, payload: string, options: { qos: 0 | 1; retain?: boolean }): Promise<void> {
    if (this.failPublish) return Promise.reject(new Error('publish failed'));
    this.published.push({ topic, payload, qos: options.qos, retain: options.retain ?? false });
    return Promise.resolve();
  }

  subscribe(topics: readonly string[]): Promise<void> {
    this.subscriptions.push([...topics]);
    return Promise.resolve();
  }

  onMessage(handler: (topic: string, payload: Buffer) => void): void {
    this.messageHandlers.push(handler);
  }

  onConnect(handler: () => void): void {
    this.connectHandlers.push(handler);
  }

  onOffline(handler: () => void): void {
    this.offlineHandlers.push(handler);
  }

  onFatal(handler: (message: string) => void): void {
    this.fatalHandlers.push(handler);
  }

  end(): Promise<void> {
    this.ended = true;
    this.connected = false;
    return Promise.resolve();
  }

  // ---- test controls
  simulateConnect(): void {
    this.connected = true;
    for (const h of this.connectHandlers) h();
  }

  simulateOffline(): void {
    this.connected = false;
    for (const h of this.offlineHandlers) h();
  }

  simulateFatal(message: string): void {
    for (const h of this.fatalHandlers) h(message);
  }

  deliver(topic: string, payload: unknown): void {
    const buf = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
    for (const h of this.messageHandlers) h(topic, buf);
  }

  on(topicSuffix: string): Published[] {
    return this.published.filter((p) => p.topic.endsWith(topicSuffix));
  }
}
