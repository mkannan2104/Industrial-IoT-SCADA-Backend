import { describe, expect, it } from 'vitest';
import { collectorTopics, heartbeatPayloadSchema, parseCollectorTopic, parseTopic, telemetryPayloadSchema, topics } from './mqtt.js';

describe('MQTT topics', () => {
  it('round-trips telemetry, heartbeat and status topics', () => {
    expect(parseTopic(topics.telemetry('PLANT-A', 'EM-001'))).toEqual({ kind: 'telemetry', plantCode: 'PLANT-A', deviceCode: 'EM-001' });
    expect(parseTopic(topics.heartbeat('PLANT-A', 'EM-001'))).toEqual({ kind: 'heartbeat', plantCode: 'PLANT-A', deviceCode: 'EM-001' });
    expect(parseTopic(topics.status('PLANT-A', 'EM-001'))?.kind).toBe('status');
    expect(parseTopic(topics.diagnosticsResponse('PLANT-A', 'EM-001'))?.kind).toBe('diagnostics');
  });

  it('keeps collector topics outside the device namespace', () => {
    for (const t of [collectorTopics.status, collectorTopics.config, collectorTopics.telemetry('PLANT-A', 'EM-001')]) expect(parseTopic(t)).toBeNull();
    expect(parseCollectorTopic(topics.telemetry('PLANT-A', 'EM-001'))).toBeNull();
  });

  it('parses collector topics', () => {
    expect(parseCollectorTopic(collectorTopics.telemetry('PLANT-A', 'EM-001'))).toEqual({ kind: 'telemetry', plantCode: 'PLANT-A', deviceCode: 'EM-001' });
    expect(parseCollectorTopic(collectorTopics.deviceStatus('PLANT-A', 'EM-001'))?.kind).toBe('deviceStatus');
    expect(parseCollectorTopic(collectorTopics.status)).toEqual({ kind: 'collectorStatus' });
    expect(parseCollectorTopic(collectorTopics.diagnosticsResponse)).toEqual({ kind: 'diagnostics' });
    expect(parseCollectorTopic(collectorTopics.diagnosticsRequest)).toBeNull();
    expect(parseCollectorTopic('industrix/collector/v1/P A/EM-001/telemetry')).toBeNull();
  });

  it('rejects topics outside the namespace or with invalid segments', () => {
    expect(parseTopic('industrix/v2/PLANT-A/EM-001/heartbeat')).toBeNull();
    expect(parseTopic('industrix/v1/PLANT-A/EM-001/extra/heartbeat')).toBeNull();
    expect(parseTopic('industrix/v1/P/EM-001/heartbeat')).toBeNull();
    expect(parseTopic('industrix/v1/PLANT A/EM-001/heartbeat')).toBeNull();
    expect(parseTopic('other/v1/PLANT-A/EM-001/heartbeat')).toBeNull();
  });
});

describe('MQTT payloads', () => {
  it('requires an explicit offset on timestamps', () => {
    const readings = [{ tag: 'voltage', value: 230.1 }];
    expect(telemetryPayloadSchema.safeParse({ ts: '2026-12-10T10:00:00Z', readings }).success).toBe(true);
    expect(telemetryPayloadSchema.safeParse({ ts: '2026-12-10T15:30:00+05:30', readings }).success).toBe(true);
    expect(telemetryPayloadSchema.safeParse({ ts: '2026-12-10T10:00:00', readings }).success).toBe(false);
  });

  it('defaults quality to GOOD and rejects empty or non-numeric readings', () => {
    const ok = telemetryPayloadSchema.parse({ ts: '2026-12-10T10:00:00Z', readings: [{ tag: 'voltage', value: 1 }] });
    expect(ok.readings[0]?.quality).toBe('GOOD');
    expect(telemetryPayloadSchema.safeParse({ ts: '2026-12-10T10:00:00Z', readings: [] }).success).toBe(false);
    expect(
      telemetryPayloadSchema.safeParse({ ts: '2026-12-10T10:00:00Z', readings: [{ tag: 'voltage', value: '1' }] }).success,
    ).toBe(false);
  });

  it('accepts a heartbeat with optional uptime and firmware', () => {
    expect(heartbeatPayloadSchema.safeParse({ ts: '2026-12-10T10:00:00Z', uptimeSeconds: 10, firmwareVersion: '1.2.0' }).success).toBe(true);
    expect(heartbeatPayloadSchema.safeParse({ ts: '2026-12-10T10:00:00Z', uptimeSeconds: -1 }).success).toBe(false);
  });
});
