import { Module } from '@nestjs/common';
import { BrokerModule } from '../broker/broker.module.js';
import { TelemetryModule } from '../telemetry/telemetry.module.js';
import { DeviceConfigController, DeviceConfigViewController } from './device-config.controller.js';
import { DeviceConfigService } from './device-config.service.js';

@Module({
  imports: [BrokerModule, TelemetryModule],
  controllers: [DeviceConfigController, DeviceConfigViewController],
  providers: [DeviceConfigService],
  exports: [DeviceConfigService],
})
export class DeviceConfigModule {}
