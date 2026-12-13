import { z } from 'zod';
import type { DataCollectionMode, DeviceProtocol, DeviceType, TagDataType } from './enums.js';
import type { ProtocolConfig } from './protocols.js';
import type { TagSource } from './tag-sources.js';

/**
 * Configuration a device's agent needs to poll its equipment: the device's protocol settings and its active tags
 * with their sources. Read-only for the agent.
 *
 *   GET  /api/v1/device-config                  (HTTP Basic: device code + secret)  → DeviceConfigDto
 *   industrix/v1/{plant}/{device}/config        retained notice { version, changedAt } published by the platform
 *
 * The agent keeps the retained notice subscribed; when `version` differs from the configuration it runs, it
 * downloads the new configuration. `version` is a hash of the content, so it changes only when something the
 * agent uses changes.
 */
export interface DeviceConfigTag {
  key: string;
  name: string;
  dataType: TagDataType;
  unit: string | null;
  pollingIntervalMs: number;
  /** Validated source with defaults applied; null when the tag is not mapped yet (the agent skips it). */
  source: TagSource | null;
}

export interface DeviceConfigDto {
  version: string;
  generatedAt: string;
  plantCode: string;
  deviceCode: string;
  name: string;
  /** PLATFORM: served by the platform collector; REMOTE_AGENT: by the device's own agent. */
  collection: DataCollectionMode;
  type: DeviceType;
  protocol: DeviceProtocol;
  /** Validated settings with defaults applied; null when the stored settings are incomplete (the agent must not poll). */
  protocolConfig: ProtocolConfig | null;
  /** False when the device is deactivated: the agent must stop polling. */
  isActive: boolean;
  tags: DeviceConfigTag[];
}

/**
 * Everything the platform collector polls: active PLATFORM devices of active plants (with the same per-device
 * content as DeviceConfigDto). Downloaded with the collector's service credentials:
 *
 *   GET /api/v1/collector/config                (HTTP Basic: COLLECTOR_USERNAME + COLLECTOR_PASSWORD) → CollectorConfigDto
 *   industrix/collector/v1/config               retained notice { version, changedAt } published by the platform
 */
export interface CollectorConfigDto {
  version: string;
  generatedAt: string;
  devices: (DeviceConfigDto & { collection: 'PLATFORM' })[];
}

export const deviceConfigNoticeSchema = z.object({
  version: z.string().regex(/^[a-f0-9]{16,64}$/),
  changedAt: z.iso.datetime({ offset: true }),
});
export type DeviceConfigNotice = z.infer<typeof deviceConfigNoticeSchema>;
