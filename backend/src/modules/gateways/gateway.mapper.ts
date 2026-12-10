import type { GatewayDto } from '@industrix/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { iso } from '../../common/http/pagination.js';
import { displayValue, jsonObject, stringRecord } from '../../common/utils/json.js';

export const gatewayInclude = {
  plant: { select: { id: true, code: true, name: true } },
  _count: { select: { devices: true } },
} satisfies Prisma.GatewayInclude;

export type GatewayRow = Prisma.GatewayGetPayload<{ include: typeof gatewayInclude }>;

/** Never exposes secretHash. */
export function toGatewayDto(g: GatewayRow, defaultTimeoutSeconds: number): GatewayDto {
  return {
    id: g.id,
    code: g.code,
    name: g.name,
    description: g.description,
    plant: g.plant,
    status: g.status,
    isActive: g.isActive,
    lastSeenAt: iso(g.lastSeenAt),
    statusChangedAt: iso(g.statusChangedAt),
    offlineTimeoutSeconds: g.offlineTimeoutSeconds,
    effectiveOfflineTimeoutSeconds: g.offlineTimeoutSeconds ?? defaultTimeoutSeconds,
    metadata: { ...stringRecord(g.metadata), ...reportedAsMetadata(g.reported) },
    credentialsIssuedAt: g.credentialsIssuedAt.toISOString(),
    deviceCount: g._count.devices,
    createdAt: g.createdAt.toISOString(),
    updatedAt: g.updatedAt.toISOString(),
  };
}

/** Values the gateway reports in heartbeats are surfaced as read-only metadata (prefixed "reported."). */
function reportedAsMetadata(reported: Prisma.JsonValue): Record<string, string> {
  return Object.fromEntries(
    Object.entries(jsonObject(reported))
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([k, v]) => [`reported.${k}`, displayValue(v)]),
  );
}
