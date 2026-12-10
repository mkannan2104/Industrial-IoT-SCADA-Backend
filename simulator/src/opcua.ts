/**
 * OPC UA Connection Protocol (UA-TCP, Part 6 §7.1): Hello / Acknowledge / Error messages.
 * Enough to prove that an endpoint is an OPC UA server that accepts our endpoint URL and buffer sizes.
 */

const HEADER = 8;
export const OPCUA_BUFFER_SIZE = 65_536;

export function buildHello(endpointUrl: string): Buffer {
  const url = Buffer.from(endpointUrl, 'utf8');
  const out = Buffer.alloc(HEADER + 20 + 4 + url.length);
  out.write('HELF', 0, 'ascii');
  out.writeUInt32LE(out.length, 4);
  out.writeUInt32LE(0, 8); // protocol version
  out.writeUInt32LE(OPCUA_BUFFER_SIZE, 12); // receive buffer
  out.writeUInt32LE(OPCUA_BUFFER_SIZE, 16); // send buffer
  out.writeUInt32LE(0, 20); // max message size: no limit
  out.writeUInt32LE(0, 24); // max chunk count: no limit
  out.writeInt32LE(url.length, 28);
  url.copy(out, 32);
  return out;
}

export function buildAcknowledge(): Buffer {
  const out = Buffer.alloc(HEADER + 20);
  out.write('ACKF', 0, 'ascii');
  out.writeUInt32LE(out.length, 4);
  out.writeUInt32LE(0, 8);
  out.writeUInt32LE(OPCUA_BUFFER_SIZE, 12);
  out.writeUInt32LE(OPCUA_BUFFER_SIZE, 16);
  out.writeUInt32LE(4 * 1024 * 1024, 20);
  out.writeUInt32LE(0, 24);
  return out;
}

export function buildError(statusCode: number, reason: string): Buffer {
  const text = Buffer.from(reason, 'utf8');
  const out = Buffer.alloc(HEADER + 8 + text.length);
  out.write('ERRF', 0, 'ascii');
  out.writeUInt32LE(out.length, 4);
  out.writeUInt32LE(statusCode, 8);
  out.writeInt32LE(text.length, 12);
  text.copy(out, 16);
  return out;
}

/**
 * True once a whole UA-TCP message has arrived — or as soon as the reply clearly is not one (another protocol on
 * the port), so the caller can report that immediately instead of waiting for a length that will never arrive.
 */
export function uaFrameComplete(buf: Buffer): boolean {
  if (buf.length >= 4 && !['ACKF', 'ERRF'].includes(buf.toString('ascii', 0, 4))) return true;
  return buf.length >= HEADER && buf.length >= buf.readUInt32LE(4);
}

export type HelloReply =
  | { kind: 'ack'; protocolVersion: number; receiveBufferSize: number; sendBufferSize: number; maxMessageSize: number }
  | { kind: 'error'; statusCode: number; reason: string }
  | { kind: 'invalid'; reason: string };

export function parseHelloReply(buf: Buffer): HelloReply {
  if (buf.length < HEADER) return { kind: 'invalid', reason: `Reply too short (${buf.length} bytes)` };
  const type = buf.toString('ascii', 0, 4);
  if (type === 'ACKF' && buf.length >= HEADER + 20) {
    return {
      kind: 'ack',
      protocolVersion: buf.readUInt32LE(8),
      receiveBufferSize: buf.readUInt32LE(12),
      sendBufferSize: buf.readUInt32LE(16),
      maxMessageSize: buf.readUInt32LE(20),
    };
  }
  if (type === 'ERRF' && buf.length >= HEADER + 8) {
    const len = buf.readInt32LE(12);
    const reason = len > 0 ? buf.toString('utf8', 16, Math.min(buf.length, 16 + len)) : '';
    return { kind: 'error', statusCode: buf.readUInt32LE(8), reason };
  }
  return { kind: 'invalid', reason: `Unexpected reply "${buf.toString('latin1', 0, 4).replace(/[^\x20-\x7e]/g, '.')}" — not an OPC UA server` };
}

/** Host and port of an opc.tcp:// URL (default port 4840). */
export function endpointAddress(endpointUrl: string): { host: string; port: number } {
  const url = new URL(endpointUrl.replace(/^opc\.tcp:/, 'http:'));
  return { host: url.hostname.replace(/^\[|\]$/g, ''), port: url.port ? Number(url.port) : 4840 };
}
