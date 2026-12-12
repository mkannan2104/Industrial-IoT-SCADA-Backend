import { describe, expect, it, vi } from 'vitest';
import { MAX_MQTT_PAYLOAD_BYTES } from '@industrix/contracts';
import { MessageRejectedError } from '../telemetry/ingestion-errors.js';
import { stub } from '../../../test/support/doubles.js';
import { TelemetryIngestionService } from '../telemetry/telemetry-ingestion.service.js';
import { ConnectionTestsService } from '../connection-tests/connection-tests.service.js';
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
  const tests = { handleEvent: vi.fn<ConnectionTestsService['handleEvent']>().mockResolvedValue(undefined) };
  const handler = new MqttMessageHandler(stub(TelemetryIngestionService, ingestion), stub(ConnectionTestsService, tests));
  return { ingestion, tests, handler };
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
  const requestId = '0b5c2f8e-6a1d-4d8b-9a54-2f1f6c7d8e90';

  it('routes connection-test events from the diagnostics response topic', async () => {
    const { tests, handler } = setup();
    const event = { requestId, type: 'step', ts: '2026-12-10T10:00:00Z', step: { key: 'serial.open', label: 'Open serial port', status: 'passed' } };
    await handler.handle(msg('industrix/v1/PA/EM-1/diagnostics/response', event));
    expect(tests.handleEvent).toHaveBeenCalledWith(
      { plantCode: 'PA', deviceCode: 'EM-1' },
      expect.objectContaining({ requestId, type: 'step' }),
      new Date('2026-12-10T10:00:00Z'),
    );
  });

  it('rejects malformed connection-test events and never accepts the request topic', async () => {
    const { tests, handler } = setup();
    expect(await rejectionCode(handler.handle(msg('industrix/v1/PA/EM-1/diagnostics/response', { requestId, type: 'nope' })))).toBe('SCHEMA_VIOLATION');
    expect(await rejectionCode(handler.handle(msg('industrix/v1/PA/EM-1/diagnostics/request', { requestId })))).toBe('INVALID_TOPIC');
    expect(tests.handleEvent).not.toHaveBeenCalled();
  });

  it('routes telemetry to the device named in the topic', async () => {
    const { ingestion, handler } = setup();
    await handler.handle(msg('industrix/v1/PA/EM-1/telemetry', { ts: '2026-12-10T10:00:00Z', readings: [{ tag: 'voltage', value: 1 }] }));
    expect(ingestion.ingestTelemetry).toHaveBeenCalledWith(
      { plantCode: 'PA', deviceCode: 'EM-1' },
      expect.objectContaining({ readings: [{ tag: 'voltage', value: 1, quality: 'GOOD' }] }),
      'mqtt',
      expect.any(Date),
    );
  });

  it('rejects topics that still carry a gateway level or a downlink topic', async () => {
    const { ingestion, handler } = setup();
    expect(await rejectionCode(handler.handle(msg('industrix/v1/PA/GW-1/EM-1/telemetry', { ts: '2026-12-10T10:00:00Z', readings: [{ tag: 'v', value: 1 }] })))).toBe('INVALID_TOPIC');
    expect(await rejectionCode(handler.handle(msg('industrix/v1/PA/EM-1/config', { version: 'a'.repeat(16) })))).toBe('INVALID_TOPIC');
    expect(ingestion.ingestTelemetry).not.toHaveBeenCalled();
  });

  it('passes the retain flag of status messages', async () => {
    const { ingestion, handler } = setup();
    await handler.handle(msg('industrix/v1/PA/EM-1/status', { state: 'online' }, true));
    expect(ingestion.ingestStatus).toHaveBeenCalledWith({ plantCode: 'PA', deviceCode: 'EM-1' }, { state: 'online' }, true, expect.any(Date));
  });

  it('rejects malformed messages permanently', async () => {
    const { ingestion, handler } = setup();
    expect(await rejectionCode(handler.handle(msg('foo/bar', {})))).toBe('INVALID_TOPIC');
    expect(await rejectionCode(handler.handle(msg('industrix/v1/PA/EM-1/heartbeat', '{not json')))).toBe('INVALID_JSON');
    expect(await rejectionCode(handler.handle(msg('industrix/v1/PA/EM-1/heartbeat', { ts: 'yesterday' })))).toBe('SCHEMA_VIOLATION');
    expect(
      await rejectionCode(handler.handle(msg('industrix/v1/PA/EM-1/telemetry', 'x'.repeat(MAX_MQTT_PAYLOAD_BYTES + 1)))),
    ).toBe('PAYLOAD_TOO_LARGE');
    expect(ingestion.ingestTelemetry).not.toHaveBeenCalled();
    expect(ingestion.ingestHeartbeat).not.toHaveBeenCalled();
  });
});
