import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  changeCollectionSchema,
  createDeviceSchema,
  idParamSchema,
  listDevicesQuerySchema,
  updateDeviceSchema,
  type ChangeCollectionInput,
  type CreateDeviceInput,
  type ListDevicesQuery,
  type UpdateDeviceInput,
} from '@industrix/contracts';
import { ReqMeta, type RequestMeta } from '../../common/http/request-context.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { DevicesService } from './devices.service.js';

@ApiTags('Devices')
@ApiBearerAuth()
@Controller({ path: 'devices', version: '1' })
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  @ApiOperation({ summary: 'List devices visible to the caller' })
  list(@CurrentUser() user: AuthenticatedUser, @Query({ schema: listDevicesQuerySchema }) q: ListDevicesQuery) {
    return this.devices.list(user, q);
  }

  @Roles('ADMIN')
  @Post()
  @ApiOperation({
    summary:
      'Register a device (PLC, energy meter, sensor). Read by the platform collector by default; a REMOTE_AGENT device gets MQTT credentials, returned exactly once.',
  })
  async create(@Body({ schema: createDeviceSchema }) body: CreateDeviceInput, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.devices.create(body, actor, meta) };
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthenticatedUser, @Param('id', { schema: idParamSchema }) id: string) {
    return { data: await this.devices.get(user, id) };
  }

  @Roles('ADMIN')
  @Patch(':id')
  async update(
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updateDeviceSchema }) body: UpdateDeviceInput,
    @CurrentUser() actor: AuthenticatedUser,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.devices.update(id, body, actor, meta) };
  }

  @Roles('ADMIN')
  @Post(':id/collection')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Switch who reads the device. To REMOTE_AGENT: credentials are issued (returned once). To PLATFORM: the broker client and secret are revoked. 409 COLLECTION_UNCHANGED for the current mode.',
  })
  async changeCollection(
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: changeCollectionSchema }) body: ChangeCollectionInput,
    @CurrentUser() actor: AuthenticatedUser,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.devices.changeCollection(id, body, actor, meta) };
  }

  @Roles('ADMIN')
  @Post(':id/rotate-credentials')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Issue a new secret to a remote-agent device (returned once); the old one stops working immediately' })
  async rotate(@Param('id', { schema: idParamSchema }) id: string, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.devices.rotateCredentials(id, actor, meta) };
  }

  @Roles('ADMIN')
  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  async deactivate(@Param('id', { schema: idParamSchema }) id: string, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.devices.setActive(id, false, actor, meta) };
  }

  @Roles('ADMIN')
  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  async activate(@Param('id', { schema: idParamSchema }) id: string, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.devices.setActive(id, true, actor, meta) };
  }
}
