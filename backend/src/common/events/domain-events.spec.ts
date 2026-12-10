import { describe, expect, it, vi } from 'vitest';
import { DomainEventBus } from './domain-events.js';

const event = { entity: 'TAG' as const, id: 't', plantId: 'p', gatewayId: null };

describe('DomainEventBus', () => {
  it('isolates failing handlers from the producer and other handlers', async () => {
    const bus = new DomainEventBus();
    const ok = vi.fn();
    bus.on('config.changed', () => {
      throw new Error('sync failure');
    });
    bus.on('config.changed', () => Promise.reject(new Error('async failure')));
    bus.on('config.changed', ok);
    expect(() => bus.emit('config.changed', event)).not.toThrow();
    expect(ok).toHaveBeenCalledWith(event);
    await Promise.resolve();
  });

  it('supports unsubscribing', () => {
    const bus = new DomainEventBus();
    const h = vi.fn();
    const off = bus.on('config.changed', h);
    off();
    bus.emit('config.changed', event);
    expect(h).not.toHaveBeenCalled();
  });
});
