import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { LiveReading, TelemetryUpdateEvent } from '@industrix/contracts';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { DomainEventBus, type DomainEvents } from '../../common/events/domain-events.js';

export type FlushSink = (plantId: string, event: TelemetryUpdateEvent) => void;

/**
 * Coalesces committed readings per plant: within one flush interval only the newest reading per tag is
 * kept, then one `telemetry:update` batch per plant is handed to the sink. Memory is bounded by the number
 * of distinct tags that reported during one interval.
 */
@Injectable()
export class TelemetryBroadcasterService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelemetryBroadcasterService.name);
  private readonly pending = new Map<string, Map<string, LiveReading>>();
  private timer: NodeJS.Timeout | null = null;
  private seq = 0;
  private sink: FlushSink | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly events: DomainEventBus,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    this.unsubscribe = this.events.on('telemetry.persisted', (e) => this.add(e));
    this.timer = setInterval(() => this.flush(), this.config.realtime.flushIntervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
    if (this.timer) clearInterval(this.timer);
    this.pending.clear();
  }

  setSink(sink: FlushSink): void {
    this.sink = sink;
  }

  add(e: DomainEvents['telemetry.persisted']): void {
    let byTag = this.pending.get(e.plantId);
    if (!byTag) {
      byTag = new Map();
      this.pending.set(e.plantId, byTag);
    }
    for (const r of e.readings) {
      const ts = r.time.toISOString();
      const cur = byTag.get(r.tagId);
      if (cur && cur.ts >= ts) continue;
      byTag.set(r.tagId, { tagId: r.tagId, deviceId: r.deviceId, value: r.value, quality: r.quality, ts });
    }
  }

  flush(): void {
    if (this.pending.size === 0) return;
    const batches = [...this.pending.entries()];
    this.pending.clear();
    if (!this.sink) return;
    const emittedAt = new Date().toISOString();
    for (const [plantId, byTag] of batches) {
      try {
        this.sink(plantId, { plantId, readings: [...byTag.values()], seq: ++this.seq, emittedAt });
      } catch (err) {
        this.logger.error({ err, plantId }, 'Failed to emit telemetry batch');
      }
    }
  }
}
