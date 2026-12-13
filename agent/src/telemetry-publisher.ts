import { randomUUID } from 'node:crypto';
import { MAX_READINGS_PER_MESSAGE, telemetryPayloadSchema } from '@industrix/contracts';
import type { Clock } from './clock.js';
import { errorMessage } from './errors.js';
import type { Logger } from './logger.js';
import type { MqttPort } from './mqtt/port.js';
import type { Reading, ReadingSink } from './polling/types.js';

export interface TelemetryPublisherOptions {
  mqtt: MqttPort;
  /** Telemetry topic: the device's own (agent) or the collector's topic for that device. */
  topic: string;
  clock: Clock;
  logger: Logger;
  newMessageId?: () => string;
}

/** Publishes polled readings as telemetry messages (QoS 1), validated against the platform's schema. */
export class TelemetryPublisher implements ReadingSink {
  private dropped = 0;
  private lastDropLogAt = 0;

  constructor(private readonly options: TelemetryPublisherOptions) {}

  get droppedReadings(): number {
    return this.dropped;
  }

  async publish(readings: readonly Reading[]): Promise<void> {
    const { mqtt, clock, logger } = this.options;
    if (!mqtt.connected) {
      // A stale value is worth less than no memory growth: drop and count rather than queue without bound.
      this.dropped += readings.length;
      if (clock.now() - this.lastDropLogAt >= 30_000) {
        this.lastDropLogAt = clock.now();
        logger.warn({ dropped: this.dropped }, 'MQTT broker not connected, readings dropped');
      }
      return;
    }
    const { topic } = this.options;
    for (let i = 0; i < readings.length; i += MAX_READINGS_PER_MESSAGE) {
      const chunk = readings.slice(i, i + MAX_READINGS_PER_MESSAGE);
      const payload = telemetryPayloadSchema.parse({
        messageId: (this.options.newMessageId ?? randomUUID)(),
        ts: new Date(clock.now()).toISOString(),
        readings: chunk.map((r) => ({ tag: r.tag, value: r.value, ts: new Date(r.at).toISOString(), quality: 'GOOD' })),
      });
      try {
        await mqtt.publish(topic, JSON.stringify(payload), { qos: 1 });
      } catch (error) {
        logger.warn({ err: errorMessage(error), readings: chunk.length }, 'telemetry publish failed');
      }
    }
  }
}
