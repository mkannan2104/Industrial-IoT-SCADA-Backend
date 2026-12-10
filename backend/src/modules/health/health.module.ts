import { Module } from '@nestjs/common';
import { BrokerModule } from '../broker/broker.module.js';
import { MqttModule } from '../mqtt/mqtt.module.js';
import { HealthController } from './health.controller.js';

@Module({ imports: [BrokerModule, MqttModule], controllers: [HealthController] })
export class HealthModule {}
