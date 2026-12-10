import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBasicAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { heartbeatPayloadSchema, httpTelemetrySchema, type HeartbeatPayload, type HttpTelemetryInput } from '@industrix/contracts';
import { Errors } from '../../common/http/app-exception.js';
import { Public } from '../auth/decorators/public.decorator.js';
import { GatewayAuthGuard, type GatewayRequest } from './gateway-auth.guard.js';
import { MessageRejectedError } from './ingestion-errors.js';
import { IngestionStatsService } from './ingestion-stats.service.js';
import { TelemetryIngestionService } from './telemetry-ingestion.service.js';

/**
 * HTTP ingestion for gateways that cannot hold an MQTT session. Same validation and persistence path as MQTT.
 * Authenticated with gateway credentials, not user tokens.
 */
@ApiTags('Ingestion')
@ApiBasicAuth()
@Public()
@UseGuards(GatewayAuthGuard)
@Throttle({ default: { limit: 600, ttl: 60_000 } })
@Controller({ path: 'ingest', version: '1' })
export class IngestController {
  constructor(
    private readonly ingestion: TelemetryIngestionService,
    private readonly stats: IngestionStatsService,
  ) {}

  @Post('telemetry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Submit readings of one device (gateway Basic auth)' })
  async telemetry(@Req() req: GatewayRequest, @Body({ schema: httpTelemetrySchema }) body: HttpTelemetryInput) {
    const gw = req.gateway!;
    this.stats.messageReceived();
    try {
      const { device, ...payload } = body;
      const result = await this.ingestion.ingestTelemetry({ plantCode: gw.plantCode, gatewayCode: gw.code, deviceCode: device }, payload, 'http');
      this.stats.messageProcessed(result);
      return { data: result };
    } catch (err) {
      throw this.mapRejection(err);
    }
  }

  @Post('heartbeat')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Gateway heartbeat (gateway Basic auth)' })
  async heartbeat(@Req() req: GatewayRequest, @Body({ schema: heartbeatPayloadSchema }) body: HeartbeatPayload): Promise<void> {
    const gw = req.gateway!;
    this.stats.messageReceived();
    try {
      await this.ingestion.ingestHeartbeat({ plantCode: gw.plantCode, gatewayCode: gw.code }, body);
      this.stats.messageProcessed();
    } catch (err) {
      throw this.mapRejection(err);
    }
  }

  private mapRejection(err: unknown): unknown {
    if (err instanceof MessageRejectedError) {
      this.stats.messageRejected(err.code);
      return Errors.unprocessable(err.code, err.message);
    }
    return err;
  }
}
