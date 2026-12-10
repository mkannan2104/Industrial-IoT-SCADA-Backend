import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { historyQuerySchema, latestQuerySchema, type HistoryQuery, type LatestQuery } from '@industrix/contracts';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { IngestionStatsService } from './ingestion-stats.service.js';
import { TelemetryQueryService } from './telemetry-query.service.js';

@ApiTags('Telemetry')
@ApiBearerAuth()
@Controller({ path: 'telemetry', version: '1' })
export class TelemetryController {
  constructor(
    private readonly query: TelemetryQueryService,
    private readonly stats: IngestionStatsService,
  ) {}

  @Get('latest')
  @ApiOperation({ summary: 'Latest persisted value of every active tag in scope' })
  async latest(@CurrentUser() user: AuthenticatedUser, @Query({ schema: latestQuerySchema }) q: LatestQuery) {
    return { data: await this.query.latest(user, q) };
  }

  @Get('history')
  @ApiOperation({ summary: 'Stored readings for up to 8 tags; raw or time-bucketed (min/avg/max) depending on range' })
  async history(@CurrentUser() user: AuthenticatedUser, @Query({ schema: historyQuerySchema }) q: HistoryQuery) {
    return { data: await this.query.history(user, q) };
  }

  @Roles('ADMIN')
  @Get('ingestion-stats')
  @ApiOperation({ summary: 'Ingestion counters of this backend instance since start' })
  ingestionStats() {
    return { data: this.stats.snapshot() };
  }
}
