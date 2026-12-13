import { connect, type Socket } from 'node:net';
import { SerialPort } from 'serialport';
import type { ModbusRtuConfig } from '@industrix/contracts';
import { AgentError, mapSerialOpenError, mapSocketError } from '../errors.js';

export interface LinkListener {
  data(chunk: Buffer): void;
  /** The link went down (peer closed, device unplugged, I/O error). */
  closed(error?: Error): void;
}

/** A bidirectional byte stream to the equipment: a TCP socket or a serial port. Injectable for tests. */
export interface ByteLink {
  setListener(listener: LinkListener): void;
  open(): Promise<void>;
  write(data: Buffer): Promise<void>;
  close(): Promise<void>;
}

export interface TcpLinkOptions {
  host: string;
  port: number;
  connectTimeoutMs: number;
}

export class TcpLink implements ByteLink {
  private socket: Socket | undefined;
  private listener: LinkListener | undefined;

  constructor(private readonly options: TcpLinkOptions) {}

  setListener(listener: LinkListener): void {
    this.listener = listener;
  }

  open(): Promise<void> {
    const { host, port, connectTimeoutMs } = this.options;
    const target = `${host}:${port}`;
    return new Promise<void>((resolve, reject) => {
      const socket = connect({ host, port });
      socket.setNoDelay(true);
      socket.setTimeout(connectTimeoutMs);
      let established = false;
      socket.once('connect', () => {
        established = true;
        socket.setTimeout(0);
        this.socket = socket;
        resolve();
      });
      socket.on('timeout', () => {
        if (!established) {
          socket.destroy();
          reject(new AgentError('TCP_TIMEOUT', `Connection to ${target} timed out after ${connectTimeoutMs} ms`));
        }
      });
      socket.on('data', (chunk) => this.listener?.data(chunk));
      socket.on('error', (error) => {
        if (!established) {
          reject(mapSocketError(error, target));
          return;
        }
        this.socket = undefined;
        this.listener?.closed(error);
      });
      socket.on('close', () => {
        if (established && this.socket === socket) {
          this.socket = undefined;
          this.listener?.closed();
        }
      });
    });
  }

  write(data: Buffer): Promise<void> {
    const socket = this.socket;
    if (!socket) return Promise.reject(new AgentError('LINK_CLOSED', 'TCP connection is closed'));
    return new Promise<void>((resolve, reject) => {
      socket.write(data, (error) => (error ? reject(mapSocketError(error, `${this.options.host}:${this.options.port}`)) : resolve()));
    });
  }

  close(): Promise<void> {
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return Promise.resolve();
    return new Promise<void>((resolve) => {
      socket.once('close', () => resolve());
      socket.destroy();
    });
  }
}

export type SerialLineSettings = Pick<ModbusRtuConfig, 'serialPort' | 'baudRate' | 'dataBits' | 'parity' | 'stopBits'>;

export class SerialLink implements ByteLink {
  private port: SerialPort | undefined;
  private listener: LinkListener | undefined;

  constructor(private readonly settings: SerialLineSettings) {}

  setListener(listener: LinkListener): void {
    this.listener = listener;
  }

  open(): Promise<void> {
    const s = this.settings;
    const port = new SerialPort({
      path: s.serialPort,
      baudRate: s.baudRate,
      dataBits: s.dataBits,
      parity: s.parity,
      stopBits: s.stopBits,
      autoOpen: false,
      lock: true,
    });
    return new Promise<void>((resolve, reject) => {
      port.open((error) => {
        if (error) {
          reject(mapSerialOpenError(error, s.serialPort));
          return;
        }
        this.port = port;
        port.on('data', (chunk: Buffer) => this.listener?.data(chunk));
        port.on('error', (e) => {
          this.listener?.closed(e);
        });
        port.on('close', () => {
          if (this.port === port) {
            this.port = undefined;
            this.listener?.closed();
          }
        });
        resolve();
      });
    });
  }

  write(data: Buffer): Promise<void> {
    const port = this.port;
    if (!port) return Promise.reject(new AgentError('LINK_CLOSED', `Serial port ${this.settings.serialPort} is closed`));
    return new Promise<void>((resolve, reject) => {
      port.write(data, (writeError) => {
        if (writeError) {
          reject(new AgentError('LINK_CLOSED', `Write to ${this.settings.serialPort} failed: ${writeError.message}`, { cause: writeError }));
          return;
        }
        // Resolve when the bytes have left the UART so the response timeout starts at the right moment.
        port.drain((drainError) => (drainError ? reject(new AgentError('LINK_CLOSED', `Drain of ${this.settings.serialPort} failed: ${drainError.message}`, { cause: drainError })) : resolve()));
      });
    });
  }

  close(): Promise<void> {
    const port = this.port;
    this.port = undefined;
    if (!port?.isOpen) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      port.close((error) => (error ? reject(error) : resolve()));
    });
  }
}
