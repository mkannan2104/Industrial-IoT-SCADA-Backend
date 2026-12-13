import type { Clock } from '../clock.js';
import { backoffDelay } from '../clock.js';
import { AgentError, errorMessage } from '../errors.js';
import type { Logger } from '../logger.js';
import { Mutex } from '../mutex.js';
import type { Framing, ReadRequest, ReadResult } from './codec.js';
import type { ByteLink } from './link.js';
import { ModbusMaster, type ExchangeTarget } from './master.js';

/** What a tag reader needs from a Modbus connection: one read at a time, release, shutdown. */
export interface ModbusChannel {
  readonly label: string;
  read(req: ReadRequest): Promise<ReadResult>;
  /** Closes the link (serial port / socket) after the request in flight; it reconnects on demand. */
  release(): Promise<void>;
  close(): Promise<void>;
}

export interface ModbusConnectionOptions {
  /** Human-readable endpoint for logs, e.g. "192.168.1.20:502" or "/dev/ttyUSB0". Never contains secrets. */
  label: string;
  createLink: () => ByteLink;
  framing: Framing;
  unitId: number;
  timeoutMs: number;
  clock: Clock;
  logger: Logger;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

/**
 * One physical connection (TCP socket or serial line) with lazy connect, capped exponential reconnect backoff
 * and a mutex: reads are strictly serialised, one request in flight.
 */
export class ModbusConnection implements ModbusChannel {
  private master: ModbusMaster | undefined;
  private link: ByteLink | undefined;
  private readonly mutex = new Mutex();
  private openFailures = 0;
  private retryAt = 0;
  private lastOpenError: AgentError | undefined;
  private closed = false;

  constructor(private readonly options: ModbusConnectionOptions) {}

  get label(): string {
    return this.options.label;
  }

  /** Reads from the unit of the options, or from `target` when several units share this link. */
  read(req: ReadRequest, target?: ExchangeTarget): Promise<ReadResult> {
    return this.mutex.run(async () => {
      const master = await this.ensureOpen();
      try {
        const result = await master.read(req, target);
        this.openFailures = 0;
        return result;
      } catch (error) {
        if (this.shouldReset(error)) await this.reset(error);
        throw error;
      }
    });
  }

  /** Waits for the request in flight, then closes the link (releases the serial port / socket). Reusable afterwards. */
  release(): Promise<void> {
    return this.mutex.run(() => this.reset(undefined));
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.release();
  }

  /**
   * A view of this shared link for one unit (slave address / unit ID) with its own reply timeout. Closing the view does
   * not close the link: its owner does that when no unit uses it any more.
   */
  unit(target: ExchangeTarget): ModbusChannel {
    return {
      label: `${this.options.label} unit ${target.unitId}`,
      read: (req) => this.read(req, target),
      release: () => this.release(),
      close: () => Promise.resolve(),
    };
  }

  private async ensureOpen(): Promise<ModbusMaster> {
    if (this.closed) throw new AgentError('LINK_CLOSED', `Connection to ${this.options.label} is shut down`);
    if (this.master) return this.master;
    const wait = this.retryAt - this.options.clock.now();
    if (wait > 0 && this.lastOpenError) {
      throw new AgentError(this.lastOpenError.code, `${this.lastOpenError.message} (reconnect in ${Math.ceil(wait / 1000)} s)`, { cause: this.lastOpenError });
    }
    const link = this.options.createLink();
    try {
      await link.open();
    } catch (error) {
      const failure = error instanceof AgentError ? error : new AgentError('HOST_UNREACHABLE', errorMessage(error), { cause: error });
      this.lastOpenError = failure;
      const delay = backoffDelay(this.openFailures, this.options.reconnectBaseMs ?? 1000, this.options.reconnectMaxMs ?? 30_000);
      this.openFailures += 1;
      this.retryAt = this.options.clock.now() + delay;
      this.options.logger.debug({ endpoint: this.options.label, code: failure.code, retryInMs: delay }, 'cannot open link to equipment');
      throw failure;
    }
    this.lastOpenError = undefined;
    this.link = link;
    const master: ModbusMaster = new ModbusMaster(link, {
      framing: this.options.framing,
      unitId: this.options.unitId,
      timeoutMs: this.options.timeoutMs,
      onLinkClosed: (error) => {
        // The line went away (unplugged, peer closed): forget it so the next read reconnects.
        if (this.master !== master) return;
        this.master = undefined;
        this.link = undefined;
        this.options.logger.warn({ endpoint: this.options.label, reason: error?.message ?? 'closed by the peer' }, 'link to equipment lost');
      },
    });
    this.master = master;
    this.options.logger.info({ endpoint: this.options.label }, 'connected to equipment');
    return this.master;
  }

  /** TCP desynchronises after a timeout, so the socket is dropped; a serial line only needs a reset when it is gone. */
  private shouldReset(error: unknown): boolean {
    if (!(error instanceof AgentError)) return true;
    if (error.code === 'LINK_CLOSED') return true;
    return this.options.framing === 'tcp' && error.code !== 'MODBUS_EXCEPTION';
  }

  private async reset(reason: unknown): Promise<void> {
    const link = this.link;
    this.link = undefined;
    this.master = undefined;
    if (!link) return;
    if (reason !== undefined) {
      this.options.logger.info({ endpoint: this.options.label, reason: errorMessage(reason) }, 'closing link to equipment, will reconnect');
    }
    try {
      await link.close();
    } catch (error) {
      this.options.logger.warn({ endpoint: this.options.label, err: errorMessage(error) }, 'error while closing link');
    }
  }
}
