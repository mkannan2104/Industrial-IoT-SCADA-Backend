import { describe, expect, it } from 'vitest';
import { createDeviceSchema } from './devices.js';
import { diagnosticEventSchema, diagnosticRequestSchema, startConnectionTestSchema } from './diagnostics.js';
import { parseTopic, topics } from './mqtt.js';
import { describeProtocolConfig, parseProtocolConfig } from './protocols.js';

describe('protocol settings', () => {
  it('applies Modbus TCP defaults and validates the host', () => {
    expect(parseProtocolConfig('MODBUS_TCP', { host: '192.168.1.20' })).toEqual({
      success: true,
      data: { host: '192.168.1.20', port: 502, unitId: 1, timeoutMs: 1000 },
    });
    const bad = parseProtocolConfig('MODBUS_TCP', { host: '999.1.1.1', port: 70000 });
    expect(bad.success).toBe(false);
    expect(bad.success ? [] : bad.issues.map((i) => i.path)).toEqual(['host', 'port']);
  });

  it('validates RS-485 line settings for Modbus RTU', () => {
    const ok = parseProtocolConfig('MODBUS_RTU', { serialPort: '/dev/ttyUSB0', baudRate: '19200', parity: 'even', slaveId: 3 });
    expect(ok).toEqual({
      success: true,
      data: { serialPort: '/dev/ttyUSB0', baudRate: 19200, dataBits: 8, parity: 'even', stopBits: 1, slaveId: 3, timeoutMs: 1000 },
    });
    const bad = parseProtocolConfig('MODBUS_RTU', { serialPort: 'usb', baudRate: 12345, slaveId: 0, stopBits: 3 });
    expect(bad.success ? [] : bad.issues.map((i) => i.path).toSorted()).toEqual(['baudRate', 'serialPort', 'slaveId', 'stopBits']);
    expect(parseProtocolConfig('MODBUS_RTU', { serialPort: 'COM3' }).success).toBe(true);
  });

  it('checks OPC UA endpoint, security pairing and username', () => {
    expect(parseProtocolConfig('OPC_UA', { endpointUrl: 'opc.tcp://10.0.0.5:4840/UA/Server' }).success).toBe(true);
    expect(parseProtocolConfig('OPC_UA', { endpointUrl: 'http://10.0.0.5' }).success).toBe(false);
    const mismatch = parseProtocolConfig('OPC_UA', { endpointUrl: 'opc.tcp://plc:4840', securityMode: 'Sign', securityPolicy: 'None' });
    expect(mismatch.success ? [] : mismatch.issues.map((i) => i.path)).toEqual(['securityPolicy']);
    const user = parseProtocolConfig('OPC_UA', { endpointUrl: 'opc.tcp://plc:4840', authentication: 'username' });
    expect(user.success ? [] : user.issues.map((i) => i.path)).toEqual(['username']);
  });

  it('rejects unknown settings such as stored passwords', () => {
    const r = parseProtocolConfig('OPC_UA', { endpointUrl: 'opc.tcp://plc:4840', password: 'x' });
    expect(r.success ? '' : r.issues[0]?.message).toMatch(/Unknown setting.*password/);
  });

  it('reports device-form errors at protocolConfig.<field>', () => {
    const r = createDeviceSchema.safeParse({
      plantId: '6f1c1a52-0f3a-4f8e-9a51-6f0d3c7c2a11',
      code: 'EM-1',
      name: 'Meter',
      type: 'ENERGY_METER',
      protocol: 'MODBUS_RTU',
      protocolConfig: { serialPort: '/dev/ttyUSB0', baudRate: 1234 },
    });
    expect(r.success ? [] : r.error.issues.map((i) => i.path.join('.'))).toEqual(['protocolConfig.baudRate']);
  });

  it('offers each device type only its communication protocols', () => {
    const base = { plantId: '6f1c1a52-0f3a-4f8e-9a51-6f0d3c7c2a11', code: 'DEV-1', name: 'Device' };
    const ok = (type: string, protocol: string, protocolConfig: object) => createDeviceSchema.safeParse({ ...base, type, protocol, protocolConfig }).success;
    expect(ok('ENERGY_METER', 'RS232', { serialPort: 'COM3' })).toBe(true);
    expect(ok('ENERGY_METER', 'ETHERNET', { host: '10.0.0.5', port: 4001 })).toBe(true);
    expect(ok('PLC', 'OPC_UA', { endpointUrl: 'opc.tcp://10.0.0.6:4840' })).toBe(true);
    expect(ok('PLC', 'MODBUS_TCP', { host: '10.0.0.6' })).toBe(true);
    const bad = createDeviceSchema.safeParse({ ...base, type: 'PLC', protocol: 'RS232', protocolConfig: { serialPort: 'COM3' } });
    expect(bad.success ? [] : bad.error.issues.map((i) => i.path.join('.'))).toEqual(['protocol']);
    expect(ok('ENERGY_METER', 'OPC_UA', { endpointUrl: 'opc.tcp://10.0.0.6:4840' })).toBe(false);
  });

  it('requires a port for Ethernet and describes RS-232 and Ethernet settings', () => {
    const r = parseProtocolConfig('ETHERNET', { host: '10.0.0.5' });
    expect(r.success ? '' : r.issues[0]?.message).toBe('Port is required');
    expect(describeProtocolConfig('ETHERNET', { host: '10.0.0.5', port: 4001, unitId: 2 })).toBe('10.0.0.5:4001 · unit 2');
    expect(describeProtocolConfig('RS232', { serialPort: 'COM3', baudRate: 19200, parity: 'even', slaveId: 1 })).toBe('COM3 · 19200 8E1 · slave 1');
  });

  it('summarises settings', () => {
    expect(describeProtocolConfig('MODBUS_RTU', { serialPort: '/dev/ttyUSB0', baudRate: 9600, slaveId: 3 })).toBe('/dev/ttyUSB0 · 9600 8N1 · slave 3');
  });
});

describe('diagnostics contract', () => {
  const id = '0b8f3f9e-4d1c-4f53-9d38-1c1f7c8a9e10';

  it('routes the response topic', () => {
    expect(parseTopic(topics.diagnosticsResponse('PLANT-A', 'EM-001'))).toEqual({ kind: 'diagnostics', plantCode: 'PLANT-A', deviceCode: 'EM-001' });
    expect(parseTopic(topics.diagnosticsRequest('PLANT-A', 'EM-001'))).toBeNull();
  });

  it('only allows read probes', () => {
    const base = { requestId: id, device: 'EM-001', issuedAt: '2026-12-10T08:00:00Z', expiresAt: '2026-12-10T08:00:30Z', protocol: 'MODBUS_TCP', config: { host: 'x' } };
    expect(diagnosticRequestSchema.parse({ ...base, probe: {} }).probe.modbus).toEqual({ functionCode: 3, address: 0, quantity: 1, wordOrder: 'big', scale: 1, offset: 0 });
    expect(diagnosticRequestSchema.safeParse({ ...base, probe: { modbus: { functionCode: 6 } } }).success).toBe(false);
    expect(diagnosticRequestSchema.safeParse({ ...base, probe: { modbus: { functionCode: 5 } } }).success).toBe(false);
    expect(diagnosticRequestSchema.safeParse({ ...base, probe: { modbus: { functionCode: 1, address: 7 } } }).success).toBe(true);
    expect(diagnosticRequestSchema.safeParse({ ...base, probe: { modbus: { functionCode: 3, value: 1 } } }).success).toBe(false);
  });

  it('validates device events', () => {
    expect(diagnosticEventSchema.safeParse({ type: 'step', requestId: id, ts: '2026-12-10T08:00:01Z', step: { key: 'serial.open', label: 'Open serial port', status: 'passed' } }).success).toBe(true);
    expect(diagnosticEventSchema.safeParse({ type: 'result', requestId: id, ts: '2026-12-10T08:00:01Z', ok: false, summary: 'x', error: { code: 'bad code', message: 'm' } }).success).toBe(false);
  });

  it('tests a saved device, or unsaved settings in a plant', () => {
    expect(startConnectionTestSchema.safeParse({ deviceId: id }).success).toBe(true);
    expect(startConnectionTestSchema.safeParse({ plantId: id, protocol: 'MODBUS_TCP', protocolConfig: { host: 'a' } }).success).toBe(true);
    expect(startConnectionTestSchema.safeParse({ deviceId: id, plantId: id }).success).toBe(false);
    expect(startConnectionTestSchema.safeParse({ gatewayId: id, protocol: 'MODBUS_TCP', protocolConfig: { host: 'a' } }).success).toBe(false);
  });

  it('defaults new devices to direct collection by the platform', () => {
    const r = createDeviceSchema.parse({ plantId: id, code: 'EM-1', name: 'Meter', type: 'ENERGY_METER', protocol: 'ETHERNET', protocolConfig: { host: '192.168.1.104', port: 502 } });
    expect(r.collection).toBe('PLATFORM');
    expect(createDeviceSchema.safeParse({ plantId: id, code: 'EM-1', name: 'Meter', type: 'ENERGY_METER', protocol: 'ETHERNET', protocolConfig: { host: '192.168.1.104', port: 502 }, collection: 'REMOTE_AGENT' }).success).toBe(true);
  });

});
