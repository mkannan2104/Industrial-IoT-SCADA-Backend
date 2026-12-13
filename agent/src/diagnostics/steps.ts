import type { DiagnosticEvent, DiagnosticStepStatus } from '@industrix/contracts';
import type { Clock } from '../clock.js';
import { errorMessage } from '../errors.js';

export interface StepSpec {
  key: string;
  label: string;
}

/** Thrown after a step was reported as failed; carries the original error for the final result. */
export class StepFailed extends Error {
  constructor(cause: unknown) {
    super(errorMessage(cause), { cause });
    this.name = 'StepFailed';
  }
}

export type EventSink = (event: DiagnosticEvent) => Promise<void>;

/** Reports the steps of a test in order (running, then passed/failed) and marks the rest skipped after a failure. */
export class StepReporter {
  private readonly reported = new Set<string>();

  constructor(
    private readonly requestId: string,
    private readonly plan: readonly StepSpec[],
    private readonly sink: EventSink,
    private readonly clock: Clock,
  ) {}

  /** Runs one step. `detail` of the returned value is shown next to the passed step. */
  async run<T>(key: string, task: () => Promise<{ value: T; detail?: string }>): Promise<T> {
    const spec = this.spec(key);
    await this.emit(spec, 'running');
    const startedAt = this.clock.now();
    try {
      const { value, detail } = await task();
      await this.emit(spec, 'passed', detail, this.clock.now() - startedAt);
      return value;
    } catch (error) {
      await this.emit(spec, 'failed', errorMessage(error), this.clock.now() - startedAt);
      await this.skipRemaining();
      throw new StepFailed(error);
    }
  }

  private spec(key: string): StepSpec {
    const spec = this.plan.find((s) => s.key === key);
    if (!spec) throw new Error(`Unknown diagnostic step ${key}`);
    return spec;
  }

  private async skipRemaining(): Promise<void> {
    for (const spec of this.plan) {
      if (!this.reported.has(spec.key)) await this.emit(spec, 'skipped');
    }
  }

  private emit(spec: StepSpec, status: DiagnosticStepStatus, detail?: string, durationMs?: number): Promise<void> {
    this.reported.add(spec.key);
    return this.sink({
      type: 'step',
      requestId: this.requestId,
      ts: new Date(this.clock.now()).toISOString(),
      step: {
        key: spec.key,
        label: spec.label,
        status,
        ...(detail === undefined ? {} : { detail: detail.slice(0, 500) }),
        ...(durationMs === undefined ? {} : { durationMs: Math.max(0, Math.round(durationMs)) }),
      },
    });
  }
}
