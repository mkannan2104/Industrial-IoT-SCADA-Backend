import { Module } from '@nestjs/common';
import { DashboardModule } from '../dashboard/dashboard.module.js';
import { RealtimeGateway } from './realtime.gateway.js';
import { TelemetryBroadcasterService } from './telemetry-broadcaster.service.js';

@Module({ imports: [DashboardModule], providers: [RealtimeGateway, TelemetryBroadcasterService], exports: [RealtimeGateway] })
export class RealtimeModule {}
