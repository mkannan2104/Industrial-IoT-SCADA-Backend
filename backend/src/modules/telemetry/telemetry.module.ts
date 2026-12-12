import { Module } from '@nestjs/common';
import { DeviceHealthModule } from '../device-health/device-health.module.js';
import { IngestController } from './ingest.controller.js';
import { GatewayAuthGuard } from './gateway-auth.guard.js';
import { IngestionRegistryService } from './ingestion-registry.service.js';
import { IngestionStatsService } from './ingestion-stats.service.js';
import { TelemetryIngestionService } from './telemetry-ingestion.service.js';
import { TelemetryQueryService } from './telemetry-query.service.js';
import { TelemetryController } from './telemetry.controller.js';
import { TelemetryRepository } from './telemetry.repository.js';

@Module({
  imports: [DeviceHealthModule],
  controllers: [TelemetryController, IngestController],
  providers: [
    TelemetryIngestionService,
    TelemetryQueryService,
    TelemetryRepository,
    IngestionRegistryService,
    IngestionStatsService,
    GatewayAuthGuard,
  ],
  exports: [TelemetryIngestionService, IngestionStatsService, IngestionRegistryService, GatewayAuthGuard],
})
export class TelemetryModule {}
