import { z } from 'zod';
import type { PlantSummary, StatusCounts } from './realtime.js';
import type { ConnectivityEventDto } from './gateways.js';

export const dashboardQuerySchema = z.object({ plantId: z.uuid().optional() });
export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;

export interface DashboardSummaryDto {
  plants: { total: number; active: number };
  gateways: StatusCounts;
  devices: StatusCounts;
  activeTags: number;
  /** Readings persisted in the last hour, from the database. */
  readingsLastHour: number;
  lastReadingAt: string | null;
  perPlant: (PlantSummary & { code: string; name: string })[];
  recentConnectivityEvents: (ConnectivityEventDto & { name: string; code: string; plantId: string })[];
  generatedAt: string;
}
