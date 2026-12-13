import {
  diagnosticEventSchema,
  diagnosticRequestSchema,
  ethernetConfigSchema,
  modbusRtuConfigSchema,
  modbusTcpConfigSchema,
  opcUaConfigSchema,
  type DiagnosticEvent,
  type DiagnosticRequest,
} from '@industrix/contracts';
import { z } from 'zod';
import type { Clock } from '../clock.js';
import { AgentError, ERROR_HINTS, errorMessage, withTimeout } from '../errors.js';
import type { FieldIo } from '../field-io.js';
import type { Logger } from '../logger.js';
import type { MqttPort } from '../mqtt/port.js';
import { runModbusProbe, runOpcUaProbe, type ProbeContext, type ProbeSuccess } from './probes.js';
import { StepFailed } from './steps.js';

export interface DiagnosticsOptions {
  mqtt: MqttPort;
  /** Topic for accepted / step / result events. */
  responseTopic: string;
  io: FieldIo;
  clock: Clock;
  logger: Logger;
  opcUaPassword: string | undefined;
  /** Requests this executor serves; others are ignored. Default: all (the collector serves every request). */
  accepts?: (request: DiagnosticRequest) => boolean;
  /** Tests running or waiting for their equipment at the same time. One more is refused with `busyError`. Default 1. */
  maxConcurrent?: number;
  /** Refusal beyond `maxConcurrent`. Default DEVICE_BUSY (agent); the collector answers COLLECTOR_BUSY. */
  busyError?: () => AgentError;
  /**
   * Waits until the test may use the equipment (endpoint lock), suspends the polling that shares it and releases the
   * shared connection; the returned function gives the equipment back. Called once for every accepted test and
   * released only after the probe has closed its own link, even when the result was already reported as timed out.
   */
  acquire: (request: DiagnosticRequest) => Promise<() => void | Promise<void>>;
}

const MAX_TEST_MS = 60_000;

function invalid(issues: readonly { path: PropertyKey[]; message: string }[]): AgentError {
  return new AgentError('CONFIG_INVALID', `Protocol settings are invalid: ${issues.map((i) => `${i.path.map(String).join('.') || 'config'}: ${i.message}`).join('; ')}`);
}

/**
 * Executes connection tests requested by the platform. Read-only by construction (the probes can only read), at most
 * `maxConcurrent` at a time, and every accepted request ends with exactly one `result` event.
 */
export class DiagnosticsService {
  private running = 0;
  /** Tests whose result was reported while their probe is still winding down: later step events are dropped. */
  private readonly reported = new Set<string>();

  constructor(private readonly options: DiagnosticsOptions) {}

  /** Raw payload from the diagnostics/request topic. Never throws. */
  async handleMessage(payload: Buffer): Promise<void> {
    const { logger } = this.options;
    let json: unknown;
    try {
      json = JSON.parse(payload.toString('utf8'));
    } catch (error) {
      logger.warn({ err: errorMessage(error) }, 'diagnostic request is not valid JSON, ignored');
      return;
    }
    const parsed = diagnosticRequestSchema.safeParse(json);
    if (!parsed.success) {
      const id = z.object({ requestId: z.uuid() }).safeParse(json);
      const reason = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      logger.warn({ reason }, 'diagnostic request does not match the schema');
      if (id.success) await this.fail(id.data.requestId, new AgentError('CONFIG_INVALID', `The test request is malformed: ${reason}`));
      return;
    }
    try {
      await this.handle(parsed.data);
    } catch (error) {
      logger.error({ requestId: parsed.data.requestId, err: errorMessage(error) }, 'diagnostic request handling crashed');
    }
  }

  async handle(request: DiagnosticRequest): Promise<void> {
    const { logger } = this.options;
    if (this.options.accepts && !this.options.accepts(request)) {
      logger.warn({ requestId: request.requestId, device: request.device }, 'diagnostic request is for another device, ignored');
      return;
    }
    // Both timestamps come from the platform's clock, so their difference is the time the platform allows for the
    // test. It is measured from receipt: comparing expiresAt with this machine's clock would depend on both clocks agreeing.
    if (this.lifetimeMs(request) <= 0) {
      await this.fail(request.requestId, new AgentError('REQUEST_EXPIRED', 'The request reached the agent after its deadline'));
      return;
    }
    if (this.running >= (this.options.maxConcurrent ?? 1)) {
      const busy = this.options.busyError?.() ?? new AgentError('DEVICE_BUSY', 'Another connection test is already running on this device agent');
      await this.fail(request.requestId, busy);
      return;
    }
    this.running += 1;
    try {
      await this.emit({ type: 'accepted', requestId: request.requestId, ts: this.ts() });
      await this.runTest(request);
    } finally {
      this.running -= 1;
    }
  }

  get activeTests(): number {
    return this.running;
  }

  private async runTest(request: DiagnosticRequest): Promise<void> {
    const { logger } = this.options;
    const deadline = new AbortController();
    let acquired = false;
    const work = (async () => {
      const release = await this.options.acquire(request);
      acquired = true;
      try {
        if (deadline.signal.aborted) throw new AgentError('REQUEST_EXPIRED', 'The equipment was busy with another connection test until this test\'s deadline');
        return await this.execute(request);
      } finally {
        await release();
      }
    })();
    try {
      const outcome = await withTimeout(work, this.deadlineMs(request), () => {
        deadline.abort();
        return acquired
          ? new AgentError('TCP_TIMEOUT', 'The test did not finish before its deadline')
          : new AgentError('REQUEST_EXPIRED', 'Another connection test on the same equipment did not finish before this test\'s deadline');
      });
      await this.succeed(request.requestId, outcome);
    } catch (error) {
      await this.fail(request.requestId, error instanceof StepFailed ? error.cause : error);
    }
    this.reported.add(request.requestId);
    // Keep the test slot and the equipment until the probe has really let go of it (it may outlive a timeout).
    await work.then(
      () => undefined,
      (error: unknown) => {
        if (deadline.signal.aborted) logger.debug({ requestId: request.requestId, err: errorMessage(error) }, 'timed-out test ended');
      },
    );
    this.reported.delete(request.requestId);
  }

  private lifetimeMs(request: DiagnosticRequest): number {
    return Date.parse(request.expiresAt) - Date.parse(request.issuedAt);
  }

  private deadlineMs(request: DiagnosticRequest): number {
    return Math.min(MAX_TEST_MS, Math.max(2000, this.lifetimeMs(request)));
  }

  private async execute(request: DiagnosticRequest): Promise<ProbeSuccess> {
    const { io, clock, logger } = this.options;
    const ctx: ProbeContext = { requestId: request.requestId, probe: request.probe, io, clock, logger, sink: (e) => this.emit(e) };
    switch (request.protocol) {
      case 'MODBUS_TCP':
      case 'ETHERNET': {
        const config = (request.protocol === 'MODBUS_TCP' ? modbusTcpConfigSchema : ethernetConfigSchema).safeParse(request.config);
        if (!config.success) throw invalid(config.error.issues);
        return runModbusProbe(ctx, { framing: 'tcp', config: config.data });
      }
      case 'MODBUS_RTU':
      case 'RS232': {
        const config = modbusRtuConfigSchema.safeParse(request.config);
        if (!config.success) throw invalid(config.error.issues);
        return runModbusProbe(ctx, { framing: 'rtu', config: config.data, protocol: request.protocol });
      }
      case 'OPC_UA': {
        const config = opcUaConfigSchema.safeParse(request.config);
        if (!config.success) throw invalid(config.error.issues);
        return runOpcUaProbe(ctx, config.data, this.options.opcUaPassword);
      }
      case 'MQTT':
        throw new AgentError('PROTOCOL_UNSUPPORTED', 'MQTT devices publish through their own session; there is nothing for the agent to test');
      default:
        throw new AgentError('PROTOCOL_UNSUPPORTED', `Protocol ${String(request.protocol)} is not supported`);
    }
  }

  private ts(): string {
    return new Date(this.options.clock.now()).toISOString();
  }

  private succeed(requestId: string, outcome: ProbeSuccess): Promise<void> {
    return this.emit({ type: 'result', requestId, ts: this.ts(), ok: true, summary: outcome.summary.slice(0, 500), metrics: outcome.metrics });
  }

  private fail(requestId: string, error: unknown): Promise<void> {
    const failure = error instanceof AgentError ? error : new AgentError('UNEXPECTED', errorMessage(error), { cause: error });
    this.options.logger.info({ requestId, code: failure.code, reason: failure.message }, 'connection test failed');
    const hint = ERROR_HINTS[failure.code];
    return this.emit({
      type: 'result',
      requestId,
      ts: this.ts(),
      ok: false,
      summary: failure.message.slice(0, 500) || failure.code,
      error: { code: failure.code, message: failure.message.slice(0, 500) || failure.code, ...(hint === undefined ? {} : { hint }) },
    });
  }

  private async emit(event: DiagnosticEvent): Promise<void> {
    const { mqtt, responseTopic, logger } = this.options;
    if (this.reported.has(event.requestId)) {
      logger.debug({ requestId: event.requestId, type: event.type }, 'test already reported, late event dropped');
      return;
    }
    const valid = diagnosticEventSchema.safeParse(event);
    if (!valid.success) {
      logger.error({ issues: valid.error.issues.map((i) => i.message), type: event.type }, 'refusing to publish an invalid diagnostic event');
      return;
    }
    try {
      await mqtt.publish(responseTopic, JSON.stringify(valid.data), { qos: 1 });
    } catch (error) {
      logger.warn({ err: errorMessage(error), type: event.type }, 'could not publish a diagnostic event');
    }
  }
}
