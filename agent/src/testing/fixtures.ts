import type { DeviceConfigDto, DeviceConfigTag } from '@industrix/contracts';
import type { Clock } from '../clock.js';
import type { FieldIo } from '../field-io.js';
import type { OpcUaConnector } from '../opcua/types.js';
import type { ByteLink, SerialLineSettings } from '../modbus/link.js';

export class ManualClock implements Clock {
  constructor(public time = Date.parse('2026-12-12T10:00:00.000Z')) {}

  now(): number {
    return this.time;
  }

  advance(ms: number): void {
    this.time += ms;
  }
}

export function modbusTag(key: string, source: Record<string, string | number | boolean>, extra: Partial<DeviceConfigTag> = {}): DeviceConfigTag {
  return { key, name: key, dataType: 'FLOAT', unit: null, pollingIntervalMs: 1000, source, ...extra };
}

export function deviceConfig(overrides: Partial<DeviceConfigDto> = {}): DeviceConfigDto {
  return {
    version: 'a'.repeat(16),
    generatedAt: '2026-12-12T10:00:00.000Z',
    plantCode: 'PLANT-1',
    deviceCode: 'EM-001',
    name: 'Energy meter',
    collection: 'REMOTE_AGENT',
    type: 'ENERGY_METER',
    protocol: 'MODBUS_TCP',
    protocolConfig: { host: '127.0.0.1', port: 502, unitId: 1, timeoutMs: 500 },
    isActive: true,
    tags: [],
    ...overrides,
  };
}

export interface FakeIoOptions {
  tcpLink?: (host: string, port: number) => ByteLink;
  serialLink?: (settings: SerialLineSettings) => ByteLink;
  resolveHost?: (host: string) => Promise<string>;
  opcUa?: OpcUaConnector;
}

function refuse(): never {
  throw new Error('not expected in this test');
}

export function fakeIo(options: FakeIoOptions = {}): FieldIo {
  return {
    tcpLink: (o) => (options.tcpLink ?? refuse)(o.host, o.port),
    serialLink: (settings) => (options.serialLink ?? refuse)(settings),
    resolveHost: options.resolveHost ?? ((host) => Promise.resolve(host)),
    opcUa: options.opcUa ?? {
      connect: () => Promise.reject(new Error('no OPC UA in this test')),
    },
  };
}

export function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const tick = () => {
      if (condition()) resolve();
      else if (Date.now() - startedAt > timeoutMs) reject(new Error('waitFor timed out'));
      else setTimeout(tick, 5);
    };
    tick();
  });
}
