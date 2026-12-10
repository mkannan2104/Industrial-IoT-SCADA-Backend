import { afterEach, describe, expect, it, vi } from 'vitest';
import { DomainEventBus } from '../../common/events/domain-events.js';
import { unitConfig } from '../../../test/support/unit-config.js';
import { TelemetryBroadcasterService, type FlushSink as Sink } from './telemetry-broadcaster.service.js';

const reading = (tagId: string, iso: string, value: number) => ({
  tagId,
  deviceId: 'd1',
  gatewayId: 'g1',
  time: new Date(iso),
  value,
  quality: 'GOOD' as const,
});

describe('TelemetryBroadcasterService', () => {
  let svc: TelemetryBroadcasterService;
  afterEach(() => svc.onModuleDestroy());

  it('coalesces to the newest reading per tag and batches per plant', () => {
    const bus = new DomainEventBus();
    svc = new TelemetryBroadcasterService(bus, unitConfig());
    svc.onModuleInit();
    const sink = vi.fn<Sink>();
    svc.setSink(sink);

    bus.emit('telemetry.persisted', { plantId: 'p1', readings: [reading('t1', '2026-01-01T00:00:01Z', 1), reading('t2', '2026-01-01T00:00:01Z', 5)] });
    bus.emit('telemetry.persisted', { plantId: 'p1', readings: [reading('t1', '2026-01-01T00:00:03Z', 3)] });
    // An older, late-arriving reading must not replace the newer one.
    bus.emit('telemetry.persisted', { plantId: 'p1', readings: [reading('t1', '2026-01-01T00:00:02Z', 2)] });
    bus.emit('telemetry.persisted', { plantId: 'p2', readings: [reading('t9', '2026-01-01T00:00:01Z', 9)] });
    svc.flush();

    expect(sink).toHaveBeenCalledTimes(2);
    const p1 = sink.mock.calls.find((c) => c[0] === 'p1')![1];
    expect(p1.readings).toHaveLength(2);
    expect(p1.readings.find((r) => r.tagId === 't1')?.value).toBe(3);
    const [first, second] = sink.mock.calls.map((c) => c[1].seq);
    expect(second).toBeGreaterThan(first ?? Infinity);

    sink.mockClear();
    svc.flush();
    expect(sink).not.toHaveBeenCalled();
  });

  it('keeps flushing other plants when the sink throws', () => {
    const bus = new DomainEventBus();
    svc = new TelemetryBroadcasterService(bus, unitConfig());
    svc.onModuleInit();
    const sink = vi.fn<Sink>().mockImplementationOnce(() => {
      throw new Error('boom');
    });
    svc.setSink(sink);
    bus.emit('telemetry.persisted', { plantId: 'p1', readings: [reading('t1', '2026-01-01T00:00:01Z', 1)] });
    bus.emit('telemetry.persisted', { plantId: 'p2', readings: [reading('t2', '2026-01-01T00:00:01Z', 1)] });
    svc.flush();
    expect(sink).toHaveBeenCalledTimes(2);
  });
});
