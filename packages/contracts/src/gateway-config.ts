import { z } from 'zod';
import type { DeviceProtocol, DeviceType, TagDataType } from './enums.js';
import type { ProtocolConfig } from './protocols.js';
import type { TagSource } from './tag-sources.js';

/**
 * Configuration a gateway needs to poll its devices: active devices with their protocol settings and active tags
 * with their sources. Read-only for the gateway.
 *
 *   GET  /api/v1/gateway-config                 (HTTP Basic: gateway code + secret)  → GatewayConfigDto
 *   industrix/v1/{plant}/{gateway}/config       retained notice { version, changedAt } published by the platform
 *
 * The gateway keeps the retained notice subscribed; when `version` differs from the configuration it runs, it
 * downloads the new configuration. `version` is a hash of the content, so it changes only when something the
 * gateway uses changes.
 */
export interface GatewayConfigTag {
  key: string;
  name: string;
  dataType: TagDataType;
  unit: string | null;
  pollingIntervalMs: number;
  /** Validated source with defaults applied; null when the tag is not mapped yet (the gateway skips it). */
  source: TagSource | null;
}

export interface GatewayConfigDevice {
  code: string;
  name: string;
  type: DeviceType;
  protocol: DeviceProtocol;
  /** Validated settings with defaults applied; null when the stored settings are incomplete (the gateway skips the device). */
  protocolConfig: ProtocolConfig | null;
  tags: GatewayConfigTag[];
}

export interface GatewayConfigDto {
  version: string;
  generatedAt: string;
  plantCode: string;
  gatewayCode: string;
  devices: GatewayConfigDevice[];
}

export const gatewayConfigNoticeSchema = z.object({
  version: z.string().regex(/^[a-f0-9]{16,64}$/),
  changedAt: z.iso.datetime({ offset: true }),
});
export type GatewayConfigNotice = z.infer<typeof gatewayConfigNoticeSchema>;
