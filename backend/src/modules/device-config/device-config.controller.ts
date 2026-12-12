import { Controller, Get, Param, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBasicAuth, ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { idParamSchema } from '@industrix/contracts';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Public } from '../auth/decorators/public.decorator.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { DeviceAuthGuard, type DeviceRequest } from '../telemetry/device-auth.guard.js';
import { DeviceConfigService } from './device-config.service.js';

/** Download endpoint for the device's agent (HTTP Basic with the device's own credentials). Read-only. */
@ApiTags('Device configuration')
@ApiBasicAuth()
@Public()
@UseGuards(DeviceAuthGuard)
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller({ path: 'device-config', version: '1' })
export class DeviceConfigController {
  constructor(private readonly configs: DeviceConfigService) {}

  @Get()
  @ApiOperation({ summary: 'Configuration of the calling device: protocol settings and tags with sources' })
  async get(@Req() req: DeviceRequest) {
    const device = req.device!;
    return { data: await this.configs.forDevice(device.id) };
  }
}

/** The same configuration as the device's agent sees it, for console users. */
@ApiTags('Devices')
@ApiBearerAuth()
@Controller({ path: 'devices', version: '1' })
export class DeviceConfigViewController {
  constructor(private readonly configs: DeviceConfigService) {}

  @Get(':id/config')
  @ApiOperation({ summary: 'Configuration the device downloads (version, protocol settings, tags with sources)' })
  async get(@CurrentUser() user: AuthenticatedUser, @Param('id', { schema: idParamSchema }) id: string) {
    return { data: await this.configs.forUser(user, id) };
  }
}
