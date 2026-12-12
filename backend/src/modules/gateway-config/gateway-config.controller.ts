import { Controller, Get, Param, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBasicAuth, ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { idParamSchema } from '@industrix/contracts';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Public } from '../auth/decorators/public.decorator.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { GatewayAuthGuard, type GatewayRequest } from '../telemetry/gateway-auth.guard.js';
import { GatewayConfigService } from './gateway-config.service.js';

/** Download endpoint for gateways (HTTP Basic with the gateway's own credentials). Read-only. */
@ApiTags('Gateway configuration')
@ApiBasicAuth()
@Public()
@UseGuards(GatewayAuthGuard)
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller({ path: 'gateway-config', version: '1' })
export class GatewayConfigController {
  constructor(private readonly configs: GatewayConfigService) {}

  @Get()
  @ApiOperation({ summary: 'Configuration of the calling gateway: active devices with protocol settings and tags with sources' })
  async get(@Req() req: GatewayRequest) {
    const gw = req.gateway!;
    return { data: await this.configs.forGateway(gw.id) };
  }
}

/** The same configuration as the gateway sees it, for console users. */
@ApiTags('Gateways')
@ApiBearerAuth()
@Controller({ path: 'gateways', version: '1' })
export class GatewayConfigViewController {
  constructor(private readonly configs: GatewayConfigService) {}

  @Get(':id/config')
  @ApiOperation({ summary: 'Configuration the gateway downloads (version, devices, tags with sources)' })
  async get(@CurrentUser() user: AuthenticatedUser, @Param('id', { schema: idParamSchema }) id: string) {
    return { data: await this.configs.forUser(user, id) };
  }
}
