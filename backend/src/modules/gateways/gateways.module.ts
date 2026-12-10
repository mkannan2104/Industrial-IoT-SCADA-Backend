import { Module } from '@nestjs/common';
import { BrokerModule } from '../broker/broker.module.js';
import { GatewaysController } from './gateways.controller.js';
import { GatewaysService } from './gateways.service.js';

@Module({ imports: [BrokerModule], controllers: [GatewaysController], providers: [GatewaysService] })
export class GatewaysModule {}
