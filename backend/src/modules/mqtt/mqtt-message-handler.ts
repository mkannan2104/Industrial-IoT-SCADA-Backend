import { Injectable } from '@nestjs/common';
import {
  MAX_MQTT_PAYLOAD_BYTES,
  diagnosticEventSchema,
  heartbeatPayloadSchema,
  parseTopic,
  statusPayloadSchema,
  telemetryPayloadSchema,
  type IngestResult,
} from '@industrix/contracts';
import type { z } from 'zod';
import { ConnectionTestsService } from '../connection-tests/connection-tests.service.js';
import { MessageRejectedError } from '../telemetry/ingestion-errors.js';
import { TelemetryIngestionService } from '../telemetry/telemetry-ingestion.service.js';

export interface InboundMessage {
  topic: string;
  payload: Buffer;
  retain: boolean;
  receivedAt: Date;
}

/**
 * Decodes, validates and routes one MQTT message. Throws MessageRejectedError for permanent problems;
 * other errors are transient and the transport retries.
 */
@Injectable()
export class MqttMessageHandler {
  constructor(
    private readonly ingestion: TelemetryIngestionService,
    private readonly connectionTests: ConnectionTestsService,
  ) {}

  async handle(msg: InboundMessage): Promise<IngestResult | undefined> {
    const route = parseTopic(msg.topic);
    if (!route) throw new MessageRejectedError('INVALID_TOPIC', `Topic outside the industrix/v1 namespace: ${msg.topic.slice(0, 200)}`);
    if (msg.payload.length > MAX_MQTT_PAYLOAD_BYTES) {
      throw new MessageRejectedError('PAYLOAD_TOO_LARGE', `Payload of ${msg.payload.length} bytes exceeds ${MAX_MQTT_PAYLOAD_BYTES}`);
    }
    const json = this.parseJson(msg.payload);
    const addr = { plantCode: route.plantCode, gatewayCode: route.gatewayCode };

    if (route.kind === 'telemetry') {
      const payload = this.validate(telemetryPayloadSchema, json);
      return this.ingestion.ingestTelemetry({ ...addr, deviceCode: route.deviceCode }, payload, 'mqtt', msg.receivedAt);
    }
    if (route.kind === 'diagnostics') {
      await this.connectionTests.handleEvent(addr, this.validate(diagnosticEventSchema, json), msg.receivedAt);
    } else if (route.kind === 'heartbeat') {
      await this.ingestion.ingestHeartbeat(addr, this.validate(heartbeatPayloadSchema, json), msg.receivedAt);
    } else {
      await this.ingestion.ingestStatus(addr, this.validate(statusPayloadSchema, json), msg.retain, msg.receivedAt);
    }
    return undefined;
  }

  private parseJson(payload: Buffer): unknown {
    try {
      return JSON.parse(payload.toString('utf8'));
    } catch {
      // Malformed JSON is a permanent, expected failure mode for untrusted input; surfaced as a rejection.
      throw new MessageRejectedError('INVALID_JSON', 'Payload is not valid JSON');
    }
  }

  private validate<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new MessageRejectedError(
        'SCHEMA_VIOLATION',
        'Payload does not match the contract',
        parsed.error.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    return parsed.data;
  }
}
