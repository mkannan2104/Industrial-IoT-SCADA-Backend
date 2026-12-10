import { describe, expect, it } from 'vitest';
import { buildAcknowledge, buildError, buildHello, endpointAddress, parseHelloReply, uaFrameComplete } from './opcua.js';

describe('OPC UA connection protocol', () => {
  it('builds a Hello that carries its own length and the endpoint URL', () => {
    const hello = buildHello('opc.tcp://plc-01:4840/UA/Server');
    expect(hello.toString('ascii', 0, 4)).toBe('HELF');
    expect(hello.readUInt32LE(4)).toBe(hello.length);
    expect(hello.toString('utf8', 32)).toBe('opc.tcp://plc-01:4840/UA/Server');
    const ack = buildAcknowledge();
    expect(uaFrameComplete(ack)).toBe(true);
    expect(uaFrameComplete(ack.subarray(0, 10))).toBe(false);
    // Another protocol on the port is recognised at once, not after a timeout.
    expect(uaFrameComplete(Buffer.from('HTTP/1.1 400'))).toBe(true);
  });

  it('parses Acknowledge, Error and foreign replies', () => {
    expect(parseHelloReply(buildAcknowledge())).toMatchObject({ kind: 'ack', protocolVersion: 0, receiveBufferSize: 65_536 });
    expect(parseHelloReply(buildError(0x80_0a_00_00, 'BadTimeout'))).toEqual({ kind: 'error', statusCode: 0x80_0a_00_00, reason: 'BadTimeout' });
    expect(parseHelloReply(Buffer.from('HTTP/1.1 400 Bad Request\r\n')).kind).toBe('invalid');
  });

  it('extracts host and port, defaulting to 4840', () => {
    expect(endpointAddress('opc.tcp://192.168.1.30')).toEqual({ host: '192.168.1.30', port: 4840 });
    expect(endpointAddress('opc.tcp://plc:4841/path')).toEqual({ host: 'plc', port: 4841 });
  });
});
