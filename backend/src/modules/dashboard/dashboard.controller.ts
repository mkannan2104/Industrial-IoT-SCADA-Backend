import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { dashboardQuerySchema, type DashboardQuery } from '@industrix/contracts';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { DashboardService } from './dashboard.service.js';

@ApiTags('Dashboard')
@ApiBearerAuth()
@Controller({ path: 'dashboard', version: '1' })
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get('summary')
  @ApiOperation({ summary: 'Fleet summary across the plants in scope (optionally one plant)' })
  async summary(@CurrentUser() user: AuthenticatedUser, @Query({ schema: dashboardQuerySchema }) q: DashboardQuery) {
    return { data: await this.dashboard.summary(user, q.plantId) };
  }
}
