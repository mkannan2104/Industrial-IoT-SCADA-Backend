import { describe, expect, it, vi } from 'vitest';
import { AgentError } from '../errors.js';
import { silentLogger } from '../logger.js';
import { ManualClock } from '../testing/fixtures.js';
import { OpcUaTagReader, toTelemetryValue, type OpcUaPollTag } from './reader.js';
import type { OpcUaConnector, OpcUaNodeValue, OpcUaSession } from './types.js';

const config = { endpointUrl: 'opc.tcp://plc:4840', securityMode: 'None', securityPolicy: 'None', authentication: 'anonymous', timeoutMs: 1000 } as const;
const tag = (key: string, nodeId: string, dataType: OpcUaPollTag['dataType'] = 'FLOAT'): OpcUaPollTag => ({ key, nodeId, dataType, pollingIntervalMs: 1000 });

type MockSession = OpcUaSession & { read: ReturnType<typeof vi.fn<OpcUaSession['read']>>; close: ReturnType<typeof vi.fn<OpcUaSession['close']>> };

function session(values: () => OpcUaNodeValue[] | Error): MockSession {
  return {
    read: vi.fn<OpcUaSession['read']>(() => {
      const v = values();
      return v instanceof Error ? Promise.reject(v) : Promise.resolve(v);
    }),
    close: vi.fn<OpcUaSession['close']>(() => Promise.resolve()),
  };
}

describe('toTelemetryValue', () => {
  it('accepts numbers, booleans and bigints; rejects the rest', () => {
    expect(toTelemetryValue(1.5)).toBe(1.5);
    expect(toTelemetryValue(true)).toBe(true);
    expect(toTelemetryValue(10n)).toBe(10);
    expect(() => toTelemetryValue('text')).toThrow(AgentError);
    expect(() => toTelemetryValue([1, 2])).toThrow(AgentError);
    expect(() => toTelemetryValue(Number.NaN)).toThrow(AgentError);
  });
});

describe('OpcUaTagReader', () => {
  it('reads all nodes with a single Read and shapes values by data type', async () => {
    const s = session(() => [{ ok: true, value: 21.4 }, { ok: true, value: 7.6 }, { ok: true, value: 1 }, { ok: false, status: 'BadNodeIdUnknown' }]);
    const connector: OpcUaConnector = { connect: vi.fn<OpcUaConnector['connect']>(() => Promise.resolve(s)) };
    const reader = new OpcUaTagReader({ config, password: undefined, connector, clock: new ManualClock(), logger: silentLogger() });
    const results = await reader.readTags([tag('temp', 'ns=2;s=T'), tag('count', 'ns=2;s=C', 'INTEGER'), tag('run', 'ns=2;s=R', 'BOOLEAN'), tag('bad', 'ns=2;s=X')]);
    expect(s.read).toHaveBeenCalledTimes(1);
    expect(s.read).toHaveBeenCalledWith(['ns=2;s=T', 'ns=2;s=C', 'ns=2;s=R', 'ns=2;s=X']);
    expect(results.map((r) => (r.ok ? r.value : r.error.message))).toEqual([21.4, 8, true, expect.stringContaining('BadNodeIdUnknown') as unknown]);
  });

  it('passes the password from the agent environment to the connector, never from config', async () => {
    const connect = vi.fn<OpcUaConnector['connect']>(() => Promise.resolve(session(() => [])));
    const reader = new OpcUaTagReader({ config, password: 'pw', connector: { connect }, clock: new ManualClock(), logger: silentLogger() });
    await reader.readTags([]);
    expect(connect).toHaveBeenCalledWith(config, 'pw');
  });

  it('fails every tag with the connect error, backs off, then reconnects', async () => {
    const clock = new ManualClock();
    const connect = vi
      .fn<OpcUaConnector['connect']>()
      .mockRejectedValueOnce(new AgentError('OPCUA_AUTH_FAILED', 'rejected'))
      .mockResolvedValue(session(() => [{ ok: true, value: 1 }]));
    const reader = new OpcUaTagReader({ config, password: undefined, connector: { connect }, clock, logger: silentLogger(), reconnectBaseMs: 1000 });
    const t = [tag('temp', 'ns=2;s=T')];
    expect((await reader.readTags(t))[0]).toMatchObject({ ok: false, error: { code: 'OPCUA_AUTH_FAILED' } });
    expect((await reader.readTags(t))[0]).toMatchObject({ ok: false, error: { code: 'OPCUA_AUTH_FAILED', message: expect.stringContaining('reconnect in') as unknown } });
    expect(connect).toHaveBeenCalledTimes(1);
    clock.advance(1500);
    expect((await reader.readTags(t))[0]).toMatchObject({ ok: true, value: 1 });
  });

  it('drops the session when a Read fails and opens a new one next cycle', async () => {
    const bad = session(() => new Error('socket closed'));
    const good = session(() => [{ ok: true, value: 3 }]);
    const connect = vi.fn<OpcUaConnector['connect']>().mockResolvedValueOnce(bad).mockResolvedValue(good);
    const clock = new ManualClock();
    const reader = new OpcUaTagReader({ config, password: undefined, connector: { connect }, clock, logger: silentLogger() });
    const t = [tag('temp', 'ns=2;s=T')];
    expect((await reader.readTags(t))[0]).toMatchObject({ ok: false });
    expect(bad.close).toHaveBeenCalled();
    expect((await reader.readTags(t))[0]).toMatchObject({ ok: true, value: 3 });
    await reader.close();
    expect(good.close).toHaveBeenCalled();
  });
});
