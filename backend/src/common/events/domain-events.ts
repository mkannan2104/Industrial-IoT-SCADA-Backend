import { Injectable, Logger } from '@nestjs/common';
import type { ConnectionTestDto, ConnectivityStatus, DataQuality } from '@industrix/contracts';

export interface PersistedReading {
  tagId: string;
  deviceId: string;
  gatewayId: string;
  time: Date;
  value: number;
  quality: DataQuality;
}

/** In-process domain events. Producers never import consumers, which keeps module boundaries acyclic. */
export interface DomainEvents {
  /** Readings committed to the database (duplicates excluded). */
  'telemetry.persisted': { plantId: string; readings: PersistedReading[] };
  /** A gateway or device changed connectivity state (already committed). */
  'connectivity.changed': {
    entityType: 'GATEWAY' | 'DEVICE';
    plantId: string;
    gatewayId: string;
    deviceId: string | null;
    from: ConnectivityStatus;
    to: ConnectivityStatus;
    lastSeenAt: Date | null;
    changedAt: Date;
    reason: string;
  };
  /** Configuration that affects ingestion or summaries changed. */
  'config.changed': {
    entity: 'PLANT' | 'GATEWAY' | 'DEVICE' | 'TAG';
    id: string;
    plantId: string;
    gatewayId: string | null;
  };
  /** A connection test changed state (already committed); carries the full run. */
  'connection-test.updated': ConnectionTestDto;
}

export type DomainEventName = keyof DomainEvents;
type Handler<K extends DomainEventName> = (payload: DomainEvents[K]) => void | Promise<void>;

@Injectable()
export class DomainEventBus {
  private readonly logger = new Logger(DomainEventBus.name);
  private readonly handlers: { [K in DomainEventName]: Set<Handler<K>> } = {
    'telemetry.persisted': new Set(),
    'connectivity.changed': new Set(),
    'config.changed': new Set(),
    'connection-test.updated': new Set(),
  };

  on<K extends DomainEventName>(event: K, handler: Handler<K>): () => void {
    const set: Set<Handler<K>> = this.handlers[event];
    set.add(handler);
    return () => set.delete(handler);
  }

  /**
   * Delivers synchronously to every handler. A failing handler is logged and does not affect the
   * producer or other handlers: by the time an event is emitted, the state change is committed.
   */
  emit<K extends DomainEventName>(event: K, payload: DomainEvents[K]): void {
    const set: Set<Handler<K>> = this.handlers[event];
    for (const handler of set) {
      try {
        const result = handler(payload);
        if (result instanceof Promise) {
          result.catch((err: unknown) => this.logger.error({ err, event }, 'Domain event handler failed'));
        }
      } catch (err) {
        this.logger.error({ err, event }, 'Domain event handler failed');
      }
    }
  }
}
