import type { DashboardSummaryDto, PlantSummary, StatusCounts } from '@industrix/contracts';

const KEYS = ['total', 'online', 'offline', 'unknown'] as const;

function sum(list: StatusCounts[]): StatusCounts {
  const out: StatusCounts = { total: 0, online: 0, offline: 0, unknown: 0 };
  for (const c of list) for (const k of KEYS) out[k] += c[k];
  return out;
}

/**
 * Applies a realtime `dashboard:summary` for one plant to the cached fleet summary and recomputes totals.
 * Older summaries (by generatedAt) and plants not in the summary are ignored.
 */
export function mergePlantSummary(dto: DashboardSummaryDto, s: PlantSummary): DashboardSummaryDto {
  const idx = dto.perPlant.findIndex((p) => p.plantId === s.plantId);
  if (idx === -1) return dto;
  const current = dto.perPlant[idx]!;
  if (current.generatedAt > s.generatedAt) return dto;
  const perPlant = dto.perPlant.map((p, i) => (i === idx ? { ...p, ...s } : p));
  return {
    ...dto,
    perPlant,
    gateways: sum(perPlant.map((p) => p.gateways)),
    devices: sum(perPlant.map((p) => p.devices)),
    activeTags: perPlant.reduce((n, p) => n + p.activeTags, 0),
  };
}
