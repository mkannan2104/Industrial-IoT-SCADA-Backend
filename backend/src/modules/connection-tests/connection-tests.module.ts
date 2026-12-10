import { Module } from '@nestjs/common';
import { BrokerModule } from '../broker/broker.module.js';
import { ConnectionTestsController } from './connection-tests.controller.js';
import { ConnectionTestsService } from './connection-tests.service.js';

@Module({
  imports: [BrokerModule],
  controllers: [ConnectionTestsController],
  providers: [ConnectionTestsService],
  exports: [ConnectionTestsService],
})
export class ConnectionTestsModule {}
