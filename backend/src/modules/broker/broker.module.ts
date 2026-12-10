import { Module } from '@nestjs/common';
import { BrokerProvisioningService } from './broker-provisioning.service.js';

@Module({ providers: [BrokerProvisioningService], exports: [BrokerProvisioningService] })
export class BrokerModule {}
