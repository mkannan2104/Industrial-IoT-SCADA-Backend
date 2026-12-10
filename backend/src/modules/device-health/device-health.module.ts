import { Module } from '@nestjs/common';
import { ConnectivityController } from './connectivity.controller.js';
import { DeviceHealthService } from './device-health.service.js';
import { OfflineSweeperService } from './offline-sweeper.service.js';

@Module({
  controllers: [ConnectivityController],
  providers: [DeviceHealthService, OfflineSweeperService],
  exports: [DeviceHealthService, OfflineSweeperService],
})
export class DeviceHealthModule {}
