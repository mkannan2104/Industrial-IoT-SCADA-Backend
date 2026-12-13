import type { OpcUaConfig } from '@industrix/contracts';
import type { Clock } from '../clock.js';
import { backoffDelay } from '../clock.js';
import { AgentError, errorMessage } from '../errors.js';
import type { Logger } from '../logger.js';
import { Mutex } from '../mutex.js';
import { shapeValue, type PollTagBase, type TagReader, type TagReadResult } from '../polling/types.js';
import type { OpcUaConnector, OpcUaSession } from './types.js';

export interface OpcUaPollTag extends PollTagBase {
  nodeId: string;
}

/** Converts an OPC UA variant value to what a tag can carry; arrays, strings and dates are not telemetry. */
export function toTelemetryValue(value: unknown): number | boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new AgentError('OPCUA_READ_FAILED', `Value is ${String(value)}`);
    return value;
  }
  if (typeof value === 'bigint') return Number(value);
  throw new AgentError('OPCUA_READ_FAILED', `Value of type ${Array.isArray(value) ? 'array' : typeof value} cannot be published as a reading`);
}

export interface OpcUaReaderOptions {
  config: OpcUaConfig;
  password: string | undefined;
  connector: OpcUaConnector;
  clock: Clock;
  logger: Logger;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

/** Reads tag nodes with one OPC UA Read per cycle; the session is shared, serialised and re-created with backoff. */
export class OpcUaTagReader implements TagReader<OpcUaPollTag> {
  private session: OpcUaSession | undefined;
  private readonly mutex = new Mutex();
  private failures = 0;
  private retryAt = 0;
  private lastError: AgentError | undefined;
  private closed = false;

  constructor(private readonly options: OpcUaReaderOptions) {}

  readTags(tags: readonly OpcUaPollTag[]): Promise<TagReadResult[]> {
    return this.mutex.run(async () => {
      let session: OpcUaSession;
      try {
        session = await this.ensureSession();
      } catch (error) {
        const failure = error instanceof AgentError ? error : new AgentError('OPCUA_HANDSHAKE_FAILED', errorMessage(error), { cause: error });
        return tags.map((t): TagReadResult => ({ key: t.key, ok: false, error: failure }));
      }
      try {
        const values = await session.read(tags.map((t) => t.nodeId));
        this.failures = 0;
        return tags.map((tag, i): TagReadResult => {
          const v = values[i];
          if (!v) return { key: tag.key, ok: false, error: new AgentError('OPCUA_READ_FAILED', 'Server returned no value for the node') };
          if (!v.ok) return { key: tag.key, ok: false, error: new AgentError('OPCUA_READ_FAILED', `Node ${tag.nodeId} read failed: ${v.status}`) };
          try {
            return { key: tag.key, ok: true, value: shapeValue(tag.dataType, toTelemetryValue(v.value)) };
          } catch (error) {
            return { key: tag.key, ok: false, error: error instanceof AgentError ? error : new AgentError('OPCUA_READ_FAILED', errorMessage(error), { cause: error }) };
          }
        });
      } catch (error) {
        // The service call itself failed: the session is unusable, reconnect on the next cycle.
        const failure = error instanceof AgentError ? error : new AgentError('OPCUA_READ_FAILED', errorMessage(error), { cause: error });
        await this.drop();
        return tags.map((t): TagReadResult => ({ key: t.key, ok: false, error: failure }));
      }
    });
  }

  release(): Promise<void> {
    return this.mutex.run(() => this.drop());
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.release();
  }

  private async ensureSession(): Promise<OpcUaSession> {
    if (this.closed) throw new AgentError('LINK_CLOSED', 'OPC UA reader is shut down');
    if (this.session) return this.session;
    const wait = this.retryAt - this.options.clock.now();
    if (wait > 0 && this.lastError) {
      throw new AgentError(this.lastError.code, `${this.lastError.message} (reconnect in ${Math.ceil(wait / 1000)} s)`, { cause: this.lastError });
    }
    try {
      this.session = await this.options.connector.connect(this.options.config, this.options.password);
      this.lastError = undefined;
      this.options.logger.info({ endpoint: this.options.config.endpointUrl }, 'OPC UA session established');
      return this.session;
    } catch (error) {
      const failure = error instanceof AgentError ? error : new AgentError('OPCUA_HANDSHAKE_FAILED', errorMessage(error), { cause: error });
      this.lastError = failure;
      this.retryAt = this.options.clock.now() + backoffDelay(this.failures, this.options.reconnectBaseMs ?? 1000, this.options.reconnectMaxMs ?? 30_000);
      this.failures += 1;
      throw failure;
    }
  }

  private async drop(): Promise<void> {
    const session = this.session;
    this.session = undefined;
    if (!session) return;
    try {
      await session.close();
    } catch (error) {
      this.options.logger.warn({ err: errorMessage(error) }, 'error while closing the OPC UA session');
    }
  }
}
