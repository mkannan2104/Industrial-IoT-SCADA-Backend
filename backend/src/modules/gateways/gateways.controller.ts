import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  createGatewaySchema,
  idParamSchema,
  listGatewaysQuerySchema,
  updateGatewaySchema,
  type CreateGatewayInput,
  type ListGatewaysQuery,
  type UpdateGatewayInput,
} from '@industrix/contracts';
import { ReqMeta, type RequestMeta } from '../../common/http/request-context.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { GatewaysService } from './gateways.service.js';

@ApiTags('Gateways')
@ApiBearerAuth()
@Controller({ path: 'gateways', version: '1' })
export class GatewaysController {
  constructor(private readonly gateways: GatewaysService) {}

  @Get()
  @ApiOperation({ summary: 'List gateways visible to the caller' })
  list(@CurrentUser() user: AuthenticatedUser, @Query({ schema: listGatewaysQuerySchema }) q: ListGatewaysQuery) {
    return this.gateways.list(user, q);
  }

  @Roles('ADMIN')
  @Post()
  @ApiOperation({ summary: 'Register a gateway. The response contains its MQTT credentials exactly once.' })
  async create(@Body({ schema: createGatewaySchema }) body: CreateGatewayInput, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.gateways.create(body, actor, meta) };
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthenticatedUser, @Param('id', { schema: idParamSchema }) id: string) {
    return { data: await this.gateways.get(user, id) };
  }

  @Roles('ADMIN')
  @Patch(':id')
  async update(
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updateGatewaySchema }) body: UpdateGatewayInput,
    @CurrentUser() actor: AuthenticatedUser,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.gateways.update(id, body, actor, meta) };
  }

  @Roles('ADMIN')
  @Post(':id/rotate-credentials')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Issue a new gateway secret (returned once); the old one stops working immediately' })
  async rotate(@Param('id', { schema: idParamSchema }) id: string, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.gateways.rotateCredentials(id, actor, meta) };
  }

  @Roles('ADMIN')
  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deactivate a gateway and disable its broker account' })
  async deactivate(@Param('id', { schema: idParamSchema }) id: string, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.gateways.setActive(id, false, actor, meta) };
  }

  @Roles('ADMIN')
  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  async activate(@Param('id', { schema: idParamSchema }) id: string, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.gateways.setActive(id, true, actor, meta) };
  }
}
