import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  createPlantSchema,
  idParamSchema,
  listPlantsQuerySchema,
  setPlantUsersSchema,
  updatePlantSchema,
  type CreatePlantInput,
  type ListPlantsQuery,
  type SetPlantUsersInput,
  type UpdatePlantInput,
} from '@industrix/contracts';
import { ReqMeta, type RequestMeta } from '../../common/http/request-context.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { PlantsService } from './plants.service.js';

@ApiTags('Plants')
@ApiBearerAuth()
@Controller({ path: 'plants', version: '1' })
export class PlantsController {
  constructor(private readonly plants: PlantsService) {}

  @Get()
  @ApiOperation({ summary: 'List plants visible to the caller' })
  list(@CurrentUser() user: AuthenticatedUser, @Query({ schema: listPlantsQuerySchema }) q: ListPlantsQuery) {
    return this.plants.list(user, q);
  }

  @Roles('ADMIN')
  @Post()
  @ApiOperation({ summary: 'Create a plant' })
  async create(@Body({ schema: createPlantSchema }) body: CreatePlantInput, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.plants.create(body, actor, meta) };
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthenticatedUser, @Param('id', { schema: idParamSchema }) id: string) {
    return { data: await this.plants.get(user, id) };
  }

  @Roles('ADMIN')
  @Patch(':id')
  async update(
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updatePlantSchema }) body: UpdatePlantInput,
    @CurrentUser() actor: AuthenticatedUser,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.plants.update(id, body, actor, meta) };
  }

  @Roles('ADMIN')
  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deactivate a plant (telemetry is rejected, history is kept)' })
  async deactivate(@Param('id', { schema: idParamSchema }) id: string, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.plants.setActive(id, false, actor, meta) };
  }

  @Roles('ADMIN')
  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  async activate(@Param('id', { schema: idParamSchema }) id: string, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.plants.setActive(id, true, actor, meta) };
  }

  @Roles('ADMIN')
  @Get(':id/users')
  @ApiOperation({ summary: 'Operators assigned to the plant' })
  async users(@Param('id', { schema: idParamSchema }) id: string) {
    return { data: await this.plants.listUsers(id) };
  }

  @Roles('ADMIN')
  @Put(':id/users')
  @ApiOperation({ summary: 'Replace the operators assigned to the plant' })
  async setUsers(
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: setPlantUsersSchema }) body: SetPlantUsersInput,
    @CurrentUser() actor: AuthenticatedUser,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.plants.setUsers(id, body.userIds, actor, meta) };
  }
}
