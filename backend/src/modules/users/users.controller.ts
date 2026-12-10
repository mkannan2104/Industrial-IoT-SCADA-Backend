import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  createUserSchema,
  idParamSchema,
  listUsersQuerySchema,
  resetUserPasswordSchema,
  setUserPlantsSchema,
  updateUserSchema,
  type CreateUserInput,
  type ListUsersQuery,
  type ResetUserPasswordInput,
  type SetUserPlantsInput,
  type UpdateUserInput,
} from '@industrix/contracts';
import { ReqMeta, type RequestMeta } from '../../common/http/request-context.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { UsersService } from './users.service.js';

@ApiTags('Users')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller({ path: 'users', version: '1' })
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'List users' })
  list(@Query({ schema: listUsersQuerySchema }) q: ListUsersQuery) {
    return this.users.list(q);
  }

  @Post()
  @ApiOperation({ summary: 'Create a user' })
  async create(@Body({ schema: createUserSchema }) body: CreateUserInput, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.users.create(body, actor, meta) };
  }

  @Get(':id')
  async get(@Param('id', { schema: idParamSchema }) id: string) {
    return { data: await this.users.get(id) };
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update name or role' })
  async update(
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updateUserSchema }) body: UpdateUserInput,
    @CurrentUser() actor: AuthenticatedUser,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.users.update(id, body, actor, meta) };
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deactivate a user and revoke their sessions' })
  async deactivate(@Param('id', { schema: idParamSchema }) id: string, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.users.setActive(id, false, actor, meta) };
  }

  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  async activate(@Param('id', { schema: idParamSchema }) id: string, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.users.setActive(id, true, actor, meta) };
  }

  @Post(':id/reset-password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Set a new password for a user and revoke their sessions' })
  async resetPassword(
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: resetUserPasswordSchema }) body: ResetUserPasswordInput,
    @CurrentUser() actor: AuthenticatedUser,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.users.resetPassword(id, body, actor, meta);
  }

  @Put(':id/plants')
  @ApiOperation({ summary: 'Replace the plants assigned to an operator' })
  async setPlants(
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: setUserPlantsSchema }) body: SetUserPlantsInput,
    @CurrentUser() actor: AuthenticatedUser,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.users.setPlants(id, body.plantIds, actor, meta) };
  }
}
