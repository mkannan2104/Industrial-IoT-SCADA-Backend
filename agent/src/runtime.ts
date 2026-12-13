import { modbusTagSourceSchema, opcUaTagSourceSchema, type DeviceConfigDto } from '@industrix/contracts';
import type { Clock } from './clock.js';
import { createModbusConnection, resolveSettings, type ModbusChannelFactory } from './endpoints.js';
import type { FieldIo } from './field-io.js';
import type { Logger } from './logger.js';
import { ModbusTagReader, type ModbusPollTag } from './modbus/reader.js';
import { OpcUaTagReader, type OpcUaPollTag } from './opcua/reader.js';
import { DevicePoller, type CycleOutcome } from './polling/poller.js';
import type { ReadingSink } from './polling/types.js';

export interface PollingRuntime {
  start(): void;
  stop(): Promise<void>;
  pause(): Promise<void>;
  resume(): void;
  readonly failureCount: number;
  /** Number of tags being polled. */
  readonly tagCount: number;
}

export interface RuntimeDeps {
  io: FieldIo;
  sink: ReadingSink;
  clock: Clock;
  logger: Logger;
  opcUaPassword: string | undefined;
  /** Provides the Modbus channel; default: a dedicated connection per device. */
  modbusChannel?: ModbusChannelFactory;
  onCycle?: (outcome: CycleOutcome) => void;
}

export type RuntimePlan = { runtime: PollingRuntime } | { runtime: undefined; reason: string };

const idle = (reason: string): RuntimePlan => ({ runtime: undefined, reason });

/**
 * Builds the poller for a downloaded configuration, or explains why nothing is polled (inactive device, incomplete
 * settings, protocol the agent does not poll). Tags that are unmapped or invalid are skipped and logged.
 */
export function planRuntime(config: DeviceConfigDto, deps: RuntimeDeps): RuntimePlan {
  const { logger } = deps;
  if (!config.isActive) return idle('The device is deactivated in the platform: not polling');
  if (config.protocol === 'MQTT') return idle('MQTT devices publish through their own session: the agent has nothing to poll');
  if (config.protocolConfig === null) return idle('The protocol settings are incomplete in the platform: not polling (complete them in the console)');

  const common = { sink: deps.sink, clock: deps.clock, logger, ...(deps.onCycle ? { onCycle: deps.onCycle } : {}) };
  const skip = (tag: string, reason: string) => logger.warn({ tag, reason }, 'tag skipped');
  const settings = resolveSettings(config.protocol, config.protocolConfig);

  switch (settings.type) {
    case 'invalid':
      return idle(`Invalid protocol settings: ${settings.reason}`);
    case 'unsupported':
      return idle(settings.reason);
    case 'modbus': {
      const tags = modbusTags(config, skip);
      if (tags.length === 0) return idle('No active tag has a source yet: nothing to poll');
      const channel = deps.modbusChannel ? deps.modbusChannel(settings.endpoint, settings.unit) : createModbusConnection(settings.endpoint, settings.unit, deps);
      return { runtime: wrap(new DevicePoller<ModbusPollTag>({ ...common, tags, reader: new ModbusTagReader(channel) })) };
    }
    case 'opcua': {
      const tags: OpcUaPollTag[] = [];
      for (const tag of config.tags) {
        if (tag.source === null) {
          skip(tag.key, 'no source configured');
          continue;
        }
        const source = opcUaTagSourceSchema.safeParse(tag.source);
        if (!source.success) {
          skip(tag.key, source.error.issues.map((i) => i.message).join('; '));
          continue;
        }
        tags.push({ key: tag.key, dataType: tag.dataType, pollingIntervalMs: tag.pollingIntervalMs, nodeId: source.data.nodeId });
      }
      if (tags.length === 0) return idle('No active tag has a source yet: nothing to poll');
      const reader = new OpcUaTagReader({ config: settings.config, password: deps.opcUaPassword, connector: deps.io.opcUa, clock: deps.clock, logger });
      return { runtime: wrap(new DevicePoller<OpcUaPollTag>({ ...common, tags, reader })) };
    }
    default:
      return idle('Unsupported protocol settings');
  }
}

function modbusTags(config: DeviceConfigDto, skip: (tag: string, reason: string) => void): ModbusPollTag[] {
  const tags: ModbusPollTag[] = [];
  for (const tag of config.tags) {
    if (tag.source === null) {
      skip(tag.key, 'no source configured');
      continue;
    }
    const source = modbusTagSourceSchema.safeParse(tag.source);
    if (!source.success) {
      skip(tag.key, source.error.issues.map((i) => i.message).join('; '));
      continue;
    }
    tags.push({ key: tag.key, dataType: tag.dataType, pollingIntervalMs: tag.pollingIntervalMs, source: source.data });
  }
  return tags;
}

function wrap<T extends { key: string; dataType: 'FLOAT' | 'INTEGER' | 'BOOLEAN'; pollingIntervalMs: number }>(poller: DevicePoller<T>): PollingRuntime {
  return {
    start: () => poller.start(),
    stop: () => poller.stop(),
    pause: () => poller.pause(),
    resume: () => poller.resume(),
    get failureCount() {
      return poller.failureCount;
    },
    tagCount: poller.tagCount,
  };
}
