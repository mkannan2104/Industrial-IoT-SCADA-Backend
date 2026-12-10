import { Global, Module } from '@nestjs/common';
import { PlantAccessService } from './plant-access.service.js';

@Global()
@Module({ providers: [PlantAccessService], exports: [PlantAccessService] })
export class AccessModule {}
