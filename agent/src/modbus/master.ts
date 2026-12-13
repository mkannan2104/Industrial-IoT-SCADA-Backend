import { AgentError } from '../errors.js';
import { buildReadPdu, buildRtuFrame, buildTcpFrame, parseAdu, parseReadPdu, responseFrameLength, type Framing, type ReadRequest, type ReadResult } from './codec.js';
import type { ByteLink } from './link.js';

export interface MasterOptions {
  framing: Framing;
  /** Unit identifier (TCP) or slave address (RTU). */
  unitId: number;
  timeoutMs: number;
  /** Called when the link goes down (also while idle), so the owner can reconnect. */
  onLinkClosed?: (error?: Error) => void;
}

/** Slave / unit addressed by one request. Several units can share one link (RS-485 multi-drop, Modbus TCP gateway). */
export interface ExchangeTarget {
  unitId: number;
  timeoutMs: number;
}

export interface Exchange {
  request: Buffer;
  /** Complete response ADU exactly as received (not yet validated). */
  response: Buffer;
  elapsedMs: number;
}

interface Pending {
  resolve(frame: Buffer): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

/**
 * Modbus master over an already-open byte link. One request in flight at a time (callers serialise with
 * ModbusConnection). Splitting `exchange` (transport) from `decode` (protocol) lets connection tests report
 * each stage separately.
 */
export class ModbusMaster {
  private rx: Buffer = Buffer.alloc(0);
  private pending: Pending | undefined;
  private transactionId = 0;
  private lastTransactionId = 0;
  private lastTarget: ExchangeTarget;

  constructor(
    private readonly link: ByteLink,
    private readonly options: MasterOptions,
  ) {
    this.lastTarget = { unitId: options.unitId, timeoutMs: options.timeoutMs };
    link.setListener({
      data: (chunk) => this.onData(chunk),
      closed: (error) => this.onClosed(error),
    });
  }

  /** Sends one read request to `target` (default: the unit of the options) and waits for the complete reply. */
  async exchange(req: ReadRequest, target: ExchangeTarget = this.options): Promise<Exchange> {
    if (this.pending) throw new Error('A Modbus request is already in flight');
    const pdu = buildReadPdu(req);
    this.transactionId = (this.transactionId + 1) & 0xffff;
    this.lastTransactionId = this.transactionId;
    this.lastTarget = { unitId: target.unitId, timeoutMs: target.timeoutMs };
    const frame = this.options.framing === 'rtu' ? buildRtuFrame(target.unitId, pdu) : buildTcpFrame(this.transactionId, target.unitId, pdu);
    this.rx = Buffer.alloc(0);
    const startedAt = performance.now();
    const response = new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = undefined;
        reject(this.timeoutError());
      }, target.timeoutMs);
      this.pending = { resolve, reject, timer };
    });
    // Observe the outcome right away: the link may close while the write is still in progress.
    const settled = response.then(
      (adu): { adu: Buffer } => ({ adu }),
      (error: unknown): { error: unknown } => ({ error }),
    );
    try {
      await this.link.write(frame);
    } catch (error) {
      this.clearPending();
      throw error;
    }
    const outcome = await settled;
    if ('error' in outcome) throw outcome.error;
    return { request: frame, response: outcome.adu, elapsedMs: Math.round(performance.now() - startedAt) };
  }

  /** Validates and decodes a response received for `req` (the last exchange). */
  decode(req: ReadRequest, adu: Buffer): ReadResult {
    const parsed = parseAdu(this.options.framing, adu);
    const expected = this.lastTarget.unitId;
    if (this.options.framing === 'rtu') {
      if (parsed.unitId !== expected) {
        throw new AgentError('RS485_WRONG_SLAVE', `Reply from slave ${parsed.unitId}, expected ${expected}`);
      }
    } else if (parsed.transactionId !== this.lastTransactionId) {
      throw new AgentError('MODBUS_INVALID_RESPONSE', `Transaction id ${String(parsed.transactionId)} does not match request ${this.lastTransactionId}`);
    }
    return parseReadPdu(req, parsed.pdu);
  }

  async read(req: ReadRequest, target: ExchangeTarget = this.options): Promise<ReadResult> {
    const { response } = await this.exchange(req, target);
    return this.decode(req, response);
  }

  private timeoutError(): AgentError {
    const { framing } = this.options;
    const { timeoutMs, unitId } = this.lastTarget;
    const partial = this.rx.length > 0 ? ` (incomplete frame: ${this.rx.length} bytes)` : '';
    if (framing === 'rtu') {
      return new AgentError('RS485_NO_RESPONSE', `No response from slave ${unitId} within ${timeoutMs} ms${partial}`);
    }
    return new AgentError('TCP_TIMEOUT', `No response from unit ${unitId} within ${timeoutMs} ms${partial}`);
  }

  private clearPending(): Pending | undefined {
    const pending = this.pending;
    if (pending) clearTimeout(pending.timer);
    this.pending = undefined;
    return pending;
  }

  private onData(chunk: Buffer): void {
    if (!this.pending) return; // unsolicited bytes (line noise, late reply after a timeout): drop
    this.rx = Buffer.concat([this.rx, chunk]);
    try {
      const length = responseFrameLength(this.options.framing, this.rx);
      if (length !== undefined && this.rx.length >= length) {
        const frame = this.rx.subarray(0, length);
        this.rx = Buffer.alloc(0);
        this.clearPending()?.resolve(frame);
      }
    } catch (error) {
      this.rx = Buffer.alloc(0);
      this.clearPending()?.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private onClosed(error?: Error): void {
    const message = error ? `Link closed: ${error.message}` : 'Link closed by the peer';
    this.clearPending()?.reject(new AgentError('LINK_CLOSED', message, error ? { cause: error } : undefined));
    this.options.onLinkClosed?.(error);
  }
}
