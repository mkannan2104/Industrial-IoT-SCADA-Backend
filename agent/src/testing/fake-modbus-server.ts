import { createServer, type Server, type Socket } from 'node:net';
import { crc16 } from '../modbus/codec.js';

export interface RecordedRequest {
  unitId: number;
  functionCode: number;
  address: number;
  quantity: number;
}

/** In-process Modbus TCP server (read functions only) for end-to-end tests. */
export class FakeModbusServer {
  readonly holding = new Map<number, number>();
  readonly input = new Map<number, number>();
  readonly coils = new Map<number, boolean>();
  readonly discrete = new Map<number, boolean>();
  readonly requests: RecordedRequest[] = [];
  /** Addresses that make the server answer with exception 2 (illegal data address). */
  readonly badAddresses = new Set<number>();
  /** When true the server reads requests but never answers. */
  silent = false;
  connections = 0;
  private server: Server | undefined;
  private readonly sockets = new Set<Socket>();
  private boundPort = 0;

  get port(): number {
    return this.boundPort;
  }

  start(port = 0): Promise<number> {
    if (this.server) return Promise.resolve(this.boundPort);
    return new Promise((resolve, reject) => {
      const server = createServer((socket) => this.onConnection(socket));
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        const address = server.address();
        this.boundPort = typeof address === 'object' && address ? address.port : 0;
        this.server = server;
        resolve(this.boundPort);
      });
    });
  }

  dropConnections(): void {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
  }

  stop(): Promise<void> {
    this.dropConnections();
    const server = this.server;
    this.server = undefined;
    if (!server) return Promise.resolve();
    return new Promise((resolve) => server.close(() => resolve()));
  }

  private onConnection(socket: Socket): void {
    this.connections += 1;
    this.sockets.add(socket);
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 12) {
        const total = 6 + buffer.readUInt16BE(4);
        if (buffer.length < total) break;
        const frame = buffer.subarray(0, total);
        buffer = buffer.subarray(total);
        this.serve(socket, frame);
      }
    });
    socket.on('error', () => this.sockets.delete(socket)); // test peer resets are expected
    socket.on('close', () => this.sockets.delete(socket));
  }

  private serve(socket: Socket, frame: Buffer): void {
    const unitId = frame.readUInt8(6);
    const functionCode = frame.readUInt8(7);
    const address = frame.readUInt16BE(8);
    const quantity = frame.readUInt16BE(10);
    this.requests.push({ unitId, functionCode, address, quantity });
    if (this.silent) return;
    let pdu: Buffer;
    const addresses = Array.from({ length: quantity }, (_, i) => address + i);
    if (addresses.some((a) => this.badAddresses.has(a))) {
      pdu = Buffer.from([functionCode | 0x80, 2]);
    } else if (functionCode === 1 || functionCode === 2) {
      const source = functionCode === 1 ? this.coils : this.discrete;
      const bytes = Buffer.alloc(Math.ceil(quantity / 8));
      addresses.forEach((a, i) => {
        if (source.get(a)) bytes[Math.floor(i / 8)] = (bytes[Math.floor(i / 8)] ?? 0) | (1 << (i % 8));
      });
      pdu = Buffer.concat([Buffer.from([functionCode, bytes.length]), bytes]);
    } else if (functionCode === 3 || functionCode === 4) {
      const source = functionCode === 3 ? this.holding : this.input;
      const data = Buffer.alloc(quantity * 2);
      addresses.forEach((a, i) => data.writeUInt16BE(source.get(a) ?? 0, i * 2));
      pdu = Buffer.concat([Buffer.from([functionCode, data.length]), data]);
    } else {
      pdu = Buffer.from([functionCode | 0x80, 1]);
    }
    const header = Buffer.alloc(7);
    frame.copy(header, 0, 0, 4);
    header.writeUInt16BE(pdu.length + 1, 4);
    header.writeUInt8(unitId, 6);
    socket.write(Buffer.concat([header, pdu]));
  }
}

/** Builds an RTU response frame for tests: slave + PDU + CRC. */
export function rtuReply(slave: number, pdu: number[]): Buffer {
  const body = Buffer.from([slave, ...pdu]);
  const out = Buffer.alloc(body.length + 2);
  body.copy(out);
  out.writeUInt16LE(crc16(body), body.length);
  return out;
}
