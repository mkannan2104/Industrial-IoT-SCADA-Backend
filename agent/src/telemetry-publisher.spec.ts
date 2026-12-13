import { MAX_READINGS_PER_MESSAGE, telemetryPayloadSchema, topics } from '@industrix/contracts';
import { describe, expect, it } from 'vitest';
import { silentLogger } from './logger.js';
import { FakeMqtt } from './testing/fake-mqtt.js';
import { ManualClock } from './testing/fixtures.js';
import { TelemetryPublisher } from './telemetry-publisher.js';

function setup() {
  const mqtt = new FakeMqtt();
  mqtt.connected = true;
  const clock = new ManualClock();
  let n = 0;
  const publisher = new TelemetryPublisher({ mqtt, topic: topics.telemetry('P', 'D1'), clock, logger: silentLogger(), newMessageId: () => `id-${++n}` });
  return { mqtt, clock, publisher };
}

describe('TelemetryPublisher', () => {
  it('publishes a valid payload: ISO timestamps with offset, messageId, GOOD quality, QoS 1', async () => {
    const { mqtt, clock, publisher } = setup();
    await publisher.publish([{ tag: 'voltage', value: 230.5, at: clock.now() - 20 }, { tag: 'run', value: false, at: clock.now() }]);
    expect(mqtt.published).toHaveLength(1);
    const [msg] = mqtt.published;
    expect(msg).toMatchObject({ topic: 'industrix/v1/P/D1/telemetry', qos: 1, retain: false });
    const payload = telemetryPayloadSchema.parse(JSON.parse(msg?.payload ?? ''));
    expect(payload.messageId).toBe('id-1');
    expect(payload.ts).toBe('2026-12-12T10:00:00.000Z');
    expect(payload.readings).toEqual([
      { tag: 'voltage', value: 230.5, ts: '2026-12-12T09:59:59.980Z', quality: 'GOOD' },
      { tag: 'run', value: false, ts: '2026-12-12T10:00:00.000Z', quality: 'GOOD' },
    ]);
  });

  it('splits batches above the per-message limit', async () => {
    const { mqtt, clock, publisher } = setup();
    const readings = Array.from({ length: MAX_READINGS_PER_MESSAGE * 2 + 1 }, (_, i) => ({ tag: `t${i}`, value: i, at: clock.now() }));
    await publisher.publish(readings);
    expect(mqtt.published).toHaveLength(3);
    expect(mqtt.published.map((p) => telemetryPayloadSchema.parse(JSON.parse(p.payload)).readings.length)).toEqual([500, 500, 1]);
  });

  it('drops (and counts) readings while the broker is unreachable instead of queueing them', async () => {
    const { mqtt, clock, publisher } = setup();
    mqtt.connected = false;
    await publisher.publish([{ tag: 'aa', value: 1, at: clock.now() }]);
    expect(mqtt.published).toHaveLength(0);
    expect(publisher.droppedReadings).toBe(1);
  });

  it('survives a failing publish', async () => {
    const { mqtt, clock, publisher } = setup();
    mqtt.failPublish = true;
    await expect(publisher.publish([{ tag: 'aa', value: 1, at: clock.now() }])).resolves.toBeUndefined();
  });
});
