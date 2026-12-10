import { Module } from '@nestjs/common';
import { TelemetryModule } from '../telemetry/telemetry.module.js';
import { MqttIngestionService } from './mqtt-ingestion.service.js';
import { MqttMessageHandler } from './mqtt-message-handler.js';

@Module({
  imports: [TelemetryModule],
  providers: [MqttIngestionService, MqttMessageHandler],
  exports: [MqttIngestionService],
})
export class MqttModule {}
