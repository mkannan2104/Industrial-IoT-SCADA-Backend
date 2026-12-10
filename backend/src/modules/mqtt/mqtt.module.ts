import { Module } from '@nestjs/common';
import { ConnectionTestsModule } from '../connection-tests/connection-tests.module.js';
import { TelemetryModule } from '../telemetry/telemetry.module.js';
import { MqttIngestionService } from './mqtt-ingestion.service.js';
import { MqttMessageHandler } from './mqtt-message-handler.js';

@Module({
  imports: [TelemetryModule, ConnectionTestsModule],
  providers: [MqttIngestionService, MqttMessageHandler],
  exports: [MqttIngestionService],
})
export class MqttModule {}
