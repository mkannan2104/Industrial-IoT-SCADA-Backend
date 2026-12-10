import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { Public } from '../auth/decorators/public.decorator.js';
import { BrokerProvisioningService } from '../broker/broker-provisioning.service.js';
import { MqttIngestionService } from '../mqtt/mqtt-ingestion.service.js';

type Check = { status: 'up' | 'down' | 'disabled'; error?: string };

@ApiTags('Health')
@Public()
@SkipThrottle()
@Controller({ path: 'health', version: '1' })
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly broker: BrokerProvisioningService,
    private readonly mqtt: MqttIngestionService,
  ) {}

  @Get('live')
  @ApiOperation({ summary: 'Liveness: the process is running' })
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Readiness: database reachable and MQTT connections established' })
  async ready(@Res({ passthrough: true }) res: Response) {
    const database: Check = await this.prisma.ping().then(
      () => ({ status: 'up' as const }),
      (err: unknown) => ({ status: 'down' as const, error: err instanceof Error ? err.message.slice(0, 200) : 'unreachable' }),
    );
    const checks = {
      database,
      brokerProvisioning: { status: this.broker.connected ? 'up' : 'down' } as Check,
      mqttIngestion: { status: !this.mqtt.enabled ? 'disabled' : this.mqtt.connected ? 'up' : 'down' } as Check,
    };
    const ok = Object.values(checks).every((c) => c.status !== 'down');
    res.status(ok ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return { status: ok ? 'ok' : 'degraded', checks };
  }
}
