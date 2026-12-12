import { describe, expect, it } from 'vitest';
import { parseProtocolConfig, type DeviceProtocol, type ProtocolConfig } from '@industrix/contracts';
import { busConflicts, type BusDevice } from './bus-rules.js';

const cfg = (protocol: DeviceProtocol, raw: Record<string, string | number>): ProtocolConfig => {
  const r = parseProtocolConfig(protocol, raw);
  if (!r.success) throw new Error(JSON.stringify(r.issues));
  return r.data;
};
const rtu = (id: string, code: string, raw: Record<string, string | number>): BusDevice => ({ id, code, protocol: 'MODBUS_RTU', protocolConfig: raw });

describe('busConflicts — Modbus RTU', () => {
  const peers = [rtu('a', 'EM-001', { serialPort: '/dev/ttyUSB0', baudRate: 9600, slaveId: 1 }), rtu('b', 'EM-002', { serialPort: '/dev/ttyUSB0', baudRate: 9600, slaveId: 2 })];

  it('accepts a new slave with the same line settings, and devices on another port', () => {
    expect(busConflicts({ protocol: 'MODBUS_RTU', config: cfg('MODBUS_RTU', { serialPort: '/dev/ttyUSB0', slaveId: 3 }) }, peers)).toEqual([]);
    expect(busConflicts({ protocol: 'MODBUS_RTU', config: cfg('MODBUS_RTU', { serialPort: '/dev/ttyUSB1', baudRate: 19200, slaveId: 1 }) }, peers)).toEqual([]);
  });

  it('reports differing line settings and a duplicate slave ID at the right fields', () => {
    const issues = busConflicts({ protocol: 'MODBUS_RTU', config: cfg('MODBUS_RTU', { serialPort: '/dev/ttyUSB0', baudRate: 19200, parity: 'even', slaveId: 2 }) }, peers);
    expect(issues).toEqual([
      { path: 'protocolConfig.baudRate', message: 'EM-001, EM-002 on /dev/ttyUSB0 use 9600 baud; all devices on one RS-485 line must use the same baud rate' },
      { path: 'protocolConfig.parity', message: 'EM-001, EM-002 on /dev/ttyUSB0 use parity none; all devices on one RS-485 line must use the same parity' },
      { path: 'protocolConfig.slaveId', message: 'Slave ID 2 is already used by EM-002 on /dev/ttyUSB0' },
    ]);
  });

  it('ignores the device itself when it is updated', () => {
    expect(busConflicts({ id: 'b', protocol: 'MODBUS_RTU', config: cfg('MODBUS_RTU', { serialPort: '/dev/ttyUSB0', slaveId: 2 }) }, peers)).toEqual([]);
  });
});

describe('busConflicts — Modbus TCP', () => {
  const peers: BusDevice[] = [{ id: 'a', code: 'PLC-1', protocol: 'MODBUS_TCP', protocolConfig: { host: '10.0.0.5', unitId: 1 } }];

  it('rejects the same unit at the same host and port only', () => {
    expect(busConflicts({ protocol: 'MODBUS_TCP', config: cfg('MODBUS_TCP', { host: '10.0.0.5', unitId: 1 }) }, peers)).toEqual([
      { path: 'protocolConfig.unitId', message: 'Unit 1 at 10.0.0.5:502 is already used by PLC-1' },
    ]);
    expect(busConflicts({ protocol: 'MODBUS_TCP', config: cfg('MODBUS_TCP', { host: '10.0.0.5', unitId: 2 }) }, peers)).toEqual([]);
    expect(busConflicts({ protocol: 'MODBUS_TCP', config: cfg('MODBUS_TCP', { host: '10.0.0.5', port: 503, unitId: 1 }) }, peers)).toEqual([]);
  });
});
