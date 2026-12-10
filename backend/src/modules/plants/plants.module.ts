import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { PlantsController } from './plants.controller.js';
import { PlantsService } from './plants.service.js';

@Module({ imports: [UsersModule], controllers: [PlantsController], providers: [PlantsService] })
export class PlantsModule {}
