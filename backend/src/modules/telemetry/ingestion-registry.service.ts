import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { DomainEventBus } from '../../common/events/domain-events.js';
import type { TagRule } from './reading-validator.js';

export interface DeviceContext {
  id: string;
  code: string;
  isActive: boolean;
  tags: Map<string, TagRule>;
}

export interface GatewayContext {
  id: string;
  code: string;
  plantId: string;
  plantCode: string;
  plantActive: boolean;
  isActive: boolean;
  secretHash: string;
  devices: Map<string, DeviceContext>;
}

const TTL_MS = 30_000;
const NEGATIVE_TTL_MS = 5_000;
const MAX_ENTRIES = 5_000;

/**
 * Read-through cache of the configuration needed to validate telemetry (gateway → devices → tags).
 * Bounded (LRU by insertion order) and invalidated by `config.changed` events; the TTL bounds staleness
 * for changes made by other instances.
 */
@Injectable()
export class IngestionRegistryService implements OnModuleInit {
  private readonly logger = new Logger(IngestionRegistryService.name);
  private readonly cache = new Map<string, { value: GatewayContext | null; expiresAt: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: DomainEventBus,
  ) {}

  onModuleInit(): void {
    this.events.on('config.changed', (e) => {
      if (e.entity === 'PLANT') this.invalidateWhere((g) => g.plantId === e.plantId);
      else if (e.gatewayId) this.invalidateWhere((g) => g.id === e.gatewayId);
    });
  }

  async get(gatewayCode: string): Promise<GatewayContext | null> {
    const hit = this.cache.get(gatewayCode);
    if (hit && hit.expiresAt > Date.now()) {
      // Refresh recency for LRU eviction.
      this.cache.delete(gatewayCode);
      this.cache.set(gatewayCode, hit);
      return hit.value;
    }
    const value = await this.load(gatewayCode);
    this.cache.set(gatewayCode, { value, expiresAt: Date.now() + (value ? TTL_MS : NEGATIVE_TTL_MS) });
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

  private invalidateWhere(pred: (g: GatewayContext) => boolean): void {
    for (const [code, entry] of this.cache) {
      if (!entry.value || pred(entry.value)) this.cache.delete(code);
    }
  }

  private async load(code: string): Promise<GatewayContext | null> {
    const g = await this.prisma.gateway.findUnique({
      where: { code },
      include: {
        plant: { select: { code: true, isActive: true } },
        devices: { include: { tags: { select: { id: true, key: true, dataType: true, rangeMin: true, rangeMax: true, isActive: true } } } },
      },
    });
    if (!g) {
      this.logger.debug({ gatewayCode: code }, 'Unknown gateway code');
      return null;
    }
    return {
      id: g.id,
      code: g.code,
      plantId: g.plantId,
      plantCode: g.plant.code,
      plantActive: g.plant.isActive,
      isActive: g.isActive,
      secretHash: g.secretHash,
      devices: new Map(
        g.devices.map((d) => [d.code, { id: d.id, code: d.code, isActive: d.isActive, tags: new Map(d.tags.map((t) => [t.key, t])) }]),
      ),
    };
  }
}
