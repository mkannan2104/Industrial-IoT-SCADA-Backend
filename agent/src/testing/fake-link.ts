import type { ByteLink, LinkListener } from '../modbus/link.js';

/** Scripted byte link standing in for a serial port or socket. `respond` returns the bytes to deliver for a write. */
export class FakeLink implements ByteLink {
  readonly written: Buffer[] = [];
  opened = 0;
  closed = 0;
  openError: Error | undefined;
  private listener: LinkListener | undefined;

  constructor(private readonly respond: (frame: Buffer, link: FakeLink) => Buffer | Buffer[] | undefined = () => undefined) {}

  setListener(listener: LinkListener): void {
    this.listener = listener;
  }

  open(): Promise<void> {
    if (this.openError) return Promise.reject(this.openError);
    this.opened += 1;
    return Promise.resolve();
  }

  write(data: Buffer): Promise<void> {
    this.written.push(data);
    const reply = this.respond(data, this);
    if (reply) {
      const parts = Array.isArray(reply) ? reply : [reply];
      setImmediate(() => {
        for (const part of parts) this.listener?.data(part);
      });
    }
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closed += 1;
    return Promise.resolve();
  }

  /** The device was unplugged / the peer hung up. */
  simulateClose(error?: Error): void {
    this.listener?.closed(error);
  }
}
