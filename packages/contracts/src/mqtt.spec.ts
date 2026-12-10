import { describe, expect, it } from 'vitest';
import { heartbeatPayloadSchema, parseTopic, telemetryPayloadSchema, topics } from './mqtt.js';

describe('MQTT topics', () => {
  it('round-trips telemetry, heartbeat and status topics', () => {
    expect(parseTopic(topics.telemetry('PLANT-A', 'GW-001', 'EM-001'))).toEqual({
      kind: 'telemetry',
      plantCode: 'PLANT-A',
      gatewayCode: 'GW-001',
      deviceCode: 'EM-001',
    });
    expect(parseTopic(topics.heartbeat('PLANT-A', 'GW-001'))).toEqual({ kind: 'heartbeat', plantCode: 'PLANT-A', gatewayCode: 'GW-001' });
    expect(parseTopic(topics.status('PLANT-A', 'GW-001'))?.kind).toBe('status');
  });

  it('rejects topics outside the namespace or with invalid segments', () => {
    expect(parseTopic('industrix/v2/PLANT-A/GW-001/heartbeat')).toBeNull();
    expect(parseTopic('industrix/v1/PLANT-A/GW-001/EM-001/heartbeat')).toBeNull();
    expect(parseTopic('industrix/v1/P/GW-001/heartbeat')).toBeNull();
    expect(parseTopic('industrix/v1/PLANT A/GW-001/heartbeat')).toBeNull();
    expect(parseTopic('other/v1/PLANT-A/GW-001/heartbeat')).toBeNull();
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

  it('validates heartbeat device entries', () => {
    expect(heartbeatPayloadSchema.safeParse({ ts: '2026-12-10T10:00:00Z', devices: [{ device: 'EM-001', connected: true }] }).success).toBe(true);
    expect(heartbeatPayloadSchema.safeParse({ ts: '2026-12-10T10:00:00Z', devices: [{ device: 'x', connected: true }] }).success).toBe(false);
  });
});
