import { Module } from '@nestjs/common';
import { BrokerModule } from '../broker/broker.module.js';
import { TelemetryModule } from '../telemetry/telemetry.module.js';
import { GatewayConfigController, GatewayConfigViewController } from './gateway-config.controller.js';
import { GatewayConfigService } from './gateway-config.service.js';

@Module({
  imports: [BrokerModule, TelemetryModule],
  controllers: [GatewayConfigController, GatewayConfigViewController],
  providers: [GatewayConfigService],
  exports: [GatewayConfigService],
})
export class GatewayConfigModule {}
