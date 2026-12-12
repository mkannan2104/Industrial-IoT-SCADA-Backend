import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { DomainEventBus } from '../../common/events/domain-events.js';
import type { TagRule } from './reading-validator.js';

export interface DeviceContext {
  id: string;
  code: string;
  plantId: string;
  plantCode: string;
  plantActive: boolean;
  isActive: boolean;
  secretHash: string;
  tags: Map<string, TagRule>;
}

const TTL_MS = 30_000;
const NEGATIVE_TTL_MS = 5_000;
const MAX_ENTRIES = 5_000;

/**
 * Read-through cache of the configuration needed to validate telemetry (device → tags).
 * Bounded (LRU by insertion order) and invalidated by `config.changed` events; the TTL bounds staleness
 * for changes made by other instances.
 */
@Injectable()
export class IngestionRegistryService implements OnModuleInit {
  private readonly logger = new Logger(IngestionRegistryService.name);
  private readonly cache = new Map<string, { value: DeviceContext | null; expiresAt: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: DomainEventBus,
  ) {}

  onModuleInit(): void {
    this.events.on('config.changed', (e) => {
      if (e.entity === 'PLANT') this.invalidateWhere((d) => d.plantId === e.plantId);
      else if (e.deviceId) this.invalidateWhere((d) => d.id === e.deviceId);
    });
  }

  async get(deviceCode: string): Promise<DeviceContext | null> {
    const hit = this.cache.get(deviceCode);
    if (hit && hit.expiresAt > Date.now()) {
      // Refresh recency for LRU eviction.
      this.cache.delete(deviceCode);
      this.cache.set(deviceCode, hit);
      return hit.value;
    }
    const value = await this.load(deviceCode);
    this.cache.set(deviceCode, { value, expiresAt: Date.now() + (value ? TTL_MS : NEGATIVE_TTL_MS) });
    while (this.cache.size > MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    return value;
  }

  invalidateAll(): void {
    this.cache.clear();
  }

  private invalidateWhere(pred: (d: DeviceContext) => boolean): void {
    for (const [code, entry] of this.cache) {
      if (!entry.value || pred(entry.value)) this.cache.delete(code);
    }
  }

  private async load(code: string): Promise<DeviceContext | null> {
    const d = await this.prisma.device.findUnique({
      where: { code },
      include: {
        plant: { select: { code: true, isActive: true } },
        tags: { select: { id: true, key: true, dataType: true, rangeMin: true, rangeMax: true, isActive: true } },
      },
    });
    if (!d) {
      this.logger.debug({ deviceCode: code }, 'Unknown device code');
      return null;
    }
    return {
      id: d.id,
      code: d.code,
      plantId: d.plantId,
      plantCode: d.plant.code,
      plantActive: d.plant.isActive,
      isActive: d.isActive,
      secretHash: d.secretHash,
      tags: new Map(d.tags.map((t) => [t.key, t])),
    };
  }
}
