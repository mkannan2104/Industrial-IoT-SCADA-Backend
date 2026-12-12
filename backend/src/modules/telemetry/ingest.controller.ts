import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBasicAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { heartbeatPayloadSchema, httpTelemetrySchema, type HeartbeatPayload, type HttpTelemetryInput } from '@industrix/contracts';
import { Errors } from '../../common/http/app-exception.js';
import { Public } from '../auth/decorators/public.decorator.js';
import { DeviceAuthGuard, type DeviceRequest } from './device-auth.guard.js';
import { MessageRejectedError } from './ingestion-errors.js';
import { IngestionStatsService } from './ingestion-stats.service.js';
import { TelemetryIngestionService } from './telemetry-ingestion.service.js';

/**
 * HTTP ingestion for devices that cannot hold an MQTT session. Same validation and persistence path as MQTT.
 * Authenticated with the device's own credentials, not user tokens.
 */
@ApiTags('Ingestion')
@ApiBasicAuth()
@Public()
@UseGuards(DeviceAuthGuard)
@Throttle({ default: { limit: 600, ttl: 60_000 } })
@Controller({ path: 'ingest', version: '1' })
export class IngestController {
  constructor(
    private readonly ingestion: TelemetryIngestionService,
    private readonly stats: IngestionStatsService,
  ) {}

  @Post('telemetry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Submit readings of the calling device (device Basic auth)' })
  async telemetry(@Req() req: DeviceRequest, @Body({ schema: httpTelemetrySchema }) body: HttpTelemetryInput) {
    const device = req.device!;
    this.stats.messageReceived();
    try {
      const result = await this.ingestion.ingestTelemetry({ plantCode: device.plantCode, deviceCode: device.code }, body, 'http');
      this.stats.messageProcessed(result);
      return { data: result };
    } catch (err) {
      throw this.mapRejection(err);
    }
  }

  @Post('heartbeat')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Device heartbeat (device Basic auth)' })
  async heartbeat(@Req() req: DeviceRequest, @Body({ schema: heartbeatPayloadSchema }) body: HeartbeatPayload): Promise<void> {
    const device = req.device!;
    this.stats.messageReceived();
    try {
      await this.ingestion.ingestHeartbeat({ plantCode: device.plantCode, deviceCode: device.code }, body);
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
