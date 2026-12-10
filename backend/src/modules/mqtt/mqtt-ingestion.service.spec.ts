import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unitConfig } from '../../../test/support/unit-config.js';
import { MessageRejectedError } from '../telemetry/ingestion-errors.js';
import { IngestionStatsService } from '../telemetry/ingestion-stats.service.js';
import { stub } from '../../../test/support/doubles.js';
import { MqttMessageHandler } from './mqtt-message-handler.js';
import { MqttIngestionService } from './mqtt-ingestion.service.js';

const msg = { topic: 'industrix/v1/PA/GW-1/EM-1/telemetry', payload: Buffer.from('{}'), retain: false, receivedAt: new Date() };

describe('MqttIngestionService.process (worker error handling)', () => {
  let stats: IngestionStatsService;
  beforeEach(() => {
    vi.useFakeTimers();
    stats = new IngestionStatsService();
  });
  afterEach(() => vi.useRealTimers());

  type Handle = MqttMessageHandler['handle'];
  const make = (handle: Handle) => new MqttIngestionService(stub(MqttMessageHandler, { handle }), stats, unitConfig({ MQTT_INGESTION_ENABLED: 'false' }));

  it('acknowledges successfully processed messages', async () => {
    const svc = make(vi.fn<Handle>().mockResolvedValue({ accepted: 2, duplicates: 1, rejected: [] }));
    await expect(svc.process(msg)).resolves.toBe(true);
    expect(stats.snapshot().readings).toEqual({ accepted: 2, duplicates: 1, rejected: 0 });
  });

  it('acknowledges permanently rejected messages without retrying', async () => {
    const handle = vi.fn<Handle>().mockRejectedValue(new MessageRejectedError('UNKNOWN_DEVICE', 'nope'));
    const svc = make(handle);
    await expect(svc.process(msg)).resolves.toBe(true);
    expect(handle).toHaveBeenCalledTimes(1);
    expect(stats.snapshot().rejectionsByReason).toEqual({ UNKNOWN_DEVICE: 1 });
  });

  it('retries transient failures with backoff until processing succeeds', async () => {
    const handle = vi
      .fn<Handle>()
      .mockRejectedValueOnce(new Error('database unavailable'))
      .mockRejectedValueOnce(new Error('database unavailable'))
      .mockResolvedValue({ accepted: 1, duplicates: 0, rejected: [] });
    const svc = make(handle);
    const result = svc.process(msg);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(result).resolves.toBe(true);
    expect(handle).toHaveBeenCalledTimes(3);
    expect(stats.snapshot().messages).toMatchObject({ retried: 2, processed: 1 });
  });

  it('stops retrying on shutdown and leaves the message unacknowledged', async () => {
    const handle = vi.fn<Handle>().mockRejectedValue(new Error('database unavailable'));
    const svc = make(handle);
    const result = svc.process(msg);
    await vi.advanceTimersByTimeAsync(10);
    const stopping = svc.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(result).resolves.toBe(false);
    await stopping;
  });
});
