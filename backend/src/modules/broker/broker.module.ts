import { Module } from '@nestjs/common';
import { BrokerProvisioningService } from './broker-provisioning.service.js';
import { BrokerReconcileService } from './broker-reconcile.service.js';

@Module({ providers: [BrokerProvisioningService, BrokerReconcileService], exports: [BrokerProvisioningService] })
export class BrokerModule {}
