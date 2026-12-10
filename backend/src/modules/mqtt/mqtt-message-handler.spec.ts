import { describe, expect, it, vi } from 'vitest';
import { MAX_MQTT_PAYLOAD_BYTES } from '@industrix/contracts';
import { MessageRejectedError } from '../telemetry/ingestion-errors.js';
import { stub } from '../../../test/support/doubles.js';
import { TelemetryIngestionService } from '../telemetry/telemetry-ingestion.service.js';
import { MqttMessageHandler } from './mqtt-message-handler.js';

const msg = (topic: string, payload: unknown, retain = false) => ({
  topic,
  payload: Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload)),
  retain,
  receivedAt: new Date('2026-12-10T10:00:00Z'),
});

function setup() {
  const ingestion = {
    ingestTelemetry: vi.fn<TelemetryIngestionService['ingestTelemetry']>().mockResolvedValue({ accepted: 1, duplicates: 0, rejected: [] }),
    ingestHeartbeat: vi.fn<TelemetryIngestionService['ingestHeartbeat']>().mockResolvedValue(undefined),
    ingestStatus: vi.fn<TelemetryIngestionService['ingestStatus']>().mockResolvedValue(undefined),
  };
  const handler = new MqttMessageHandler(stub(TelemetryIngestionService, ingestion));
  return { ingestion, handler, msg };
}

const rejectionCode = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof MessageRejectedError ? err.code : 'OTHER';
  }
};

describe('MqttMessageHandler', () => {
  it('routes telemetry with the device from the topic', async () => {
    const { ingestion, handler, msg } = setup();
    await handler.handle(msg('industrix/v1/PA/GW-1/EM-1/telemetry', { ts: '2026-12-10T10:00:00Z', readings: [{ tag: 'voltage', value: 1 }] }));
    expect(ingestion.ingestTelemetry).toHaveBeenCalledWith(
      { plantCode: 'PA', gatewayCode: 'GW-1', deviceCode: 'EM-1' },
      expect.objectContaining({ readings: [{ tag: 'voltage', value: 1, quality: 'GOOD' }] }),
      'mqtt',
      expect.any(Date),
    );
  });

  it('passes the retain flag of status messages', async () => {
    const { ingestion, handler, msg } = setup();
    await handler.handle(msg('industrix/v1/PA/GW-1/status', { state: 'online' }, true));
    expect(ingestion.ingestStatus).toHaveBeenCalledWith({ plantCode: 'PA', gatewayCode: 'GW-1' }, { state: 'online' }, true, expect.any(Date));
  });

  it('rejects malformed messages permanently', async () => {
    const { ingestion, handler, msg } = setup();
    expect(await rejectionCode(handler.handle(msg('foo/bar', {})))).toBe('INVALID_TOPIC');
    expect(await rejectionCode(handler.handle(msg('industrix/v1/PA/GW-1/heartbeat', '{not json')))).toBe('INVALID_JSON');
    expect(await rejectionCode(handler.handle(msg('industrix/v1/PA/GW-1/heartbeat', { ts: 'yesterday' })))).toBe('SCHEMA_VIOLATION');
    expect(
      await rejectionCode(handler.handle(msg('industrix/v1/PA/GW-1/EM-1/telemetry', 'x'.repeat(MAX_MQTT_PAYLOAD_BYTES + 1)))),
    ).toBe('PAYLOAD_TOO_LARGE');
    expect(ingestion.ingestTelemetry).not.toHaveBeenCalled();
    expect(ingestion.ingestHeartbeat).not.toHaveBeenCalled();
  });
});
