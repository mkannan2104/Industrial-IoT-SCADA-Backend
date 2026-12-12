import { Module } from '@nestjs/common';
import { BrokerModule } from '../broker/broker.module.js';
import { DevicesController } from './devices.controller.js';
import { DevicesService } from './devices.service.js';

@Module({ imports: [BrokerModule], controllers: [DevicesController], providers: [DevicesService] })
export class DevicesModule {}
