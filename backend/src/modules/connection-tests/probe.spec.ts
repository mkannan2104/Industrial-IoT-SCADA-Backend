import { describe, expect, it } from 'vitest';
import { captureError } from '../../../test/support/doubles.js';
import { describeProbe, probeForTag, probeForTarget, storedProbe } from './probe.js';

const tag = (source: unknown, dataType: 'FLOAT' | 'BOOLEAN' = 'FLOAT') => ({ key: 'voltage', name: 'Voltage', unit: 'V', dataType, source });

describe('connection-test probe', () => {
  it('reads a mapped Modbus tag with its decoding settings', () => {
    const probe = probeForTag('MODBUS_RTU', tag({ registerType: 'holding', address: 100, format: 'float32', scale: 0.1 }));
    expect(probe?.modbus).toEqual({ functionCode: 3, address: 100, quantity: 2, format: 'float32', wordOrder: 'big', scale: 0.1, offset: 0 });
    expect(probe?.tag).toEqual({ key: 'voltage', name: 'Voltage', unit: 'V' });
    expect(probe && describeProbe('MODBUS_RTU', probe)).toBe('Tag voltage · Holding register 100 · float32 · × 0.1');
  });

  it('reads coils with FC01 and register bits with the bit', () => {
    expect(probeForTag('MODBUS_TCP', tag({ registerType: 'coil', address: 7 }, 'BOOLEAN'))?.modbus).toMatchObject({ functionCode: 1, address: 7, quantity: 1 });
    const bit = probeForTag('MODBUS_TCP', tag({ registerType: 'input', address: 3, format: 'bool', bit: 4 }, 'BOOLEAN'));
    expect(bit && describeProbe('MODBUS_TCP', bit)).toBe('Tag voltage · Input register 3.4');
  });

  it('returns null for unmapped or invalid sources', () => {
    expect(probeForTag('MODBUS_TCP', tag(null))).toBeNull();
    expect(probeForTag('OPC_UA', tag({ registerType: 'holding', address: 1 }))).toBeNull();
  });

  it('builds explicit and default targets and rejects targets of another protocol', () => {
    expect(describeProbe('MODBUS_TCP', probeForTarget('MODBUS_TCP', { registerType: 'input', address: 30 }))).toBe('Input register 30');
    expect(describeProbe('MODBUS_TCP', probeForTarget('MODBUS_TCP', undefined))).toBe('Holding register 0');
    expect(describeProbe('OPC_UA', probeForTarget('OPC_UA', undefined))).toBe('ServerStatus.State (ns=0;i=2259)');
    expect(describeProbe('OPC_UA', probeForTarget('OPC_UA', { nodeId: 'ns=2;s=Line1.Temp' }))).toBe('ns=2;s=Line1.Temp');
    expect(captureError(() => probeForTarget('OPC_UA', { registerType: 'holding', address: 1 }))).toMatchObject({ details: [{ path: 'target.registerType' }] });
    expect(captureError(() => probeForTarget('MODBUS_RTU', { nodeId: 'i=1' }))).toMatchObject({ details: [{ path: 'target.nodeId' }] });
  });

  it('reads rows stored before probes existed as the default probe', () => {
    expect(storedProbe({}).modbus.functionCode).toBe(3);
    expect(storedProbe(null).opcua.nodeId).toBe('ns=0;i=2259');
  });
});
