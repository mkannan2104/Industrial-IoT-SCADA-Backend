import { Module } from '@nestjs/common';
import { PlantAssignmentService } from './plant-assignment.service.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  controllers: [UsersController],
  providers: [UsersService, PlantAssignmentService],
  exports: [PlantAssignmentService],
})
export class UsersModule {}
