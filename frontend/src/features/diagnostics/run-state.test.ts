import { describe, expect, it } from 'vitest';
import { IDS, connectionTest, step } from '@/test/fixtures';
import { formatMetric, formatMs, newerRun, runDurationMs } from './run-state';

describe('newerRun', () => {
  const pending = connectionTest();
  const running1 = connectionTest({ status: 'RUNNING', acceptedAt: '2026-12-10T10:00:01Z', steps: [step('config.validate', 'passed'), step('serial.open', 'running')] });
  const running2 = connectionTest({ status: 'RUNNING', acceptedAt: '2026-12-10T10:00:01Z', steps: [step('config.validate', 'passed'), step('serial.open', 'passed')] });
  const done = connectionTest({ status: 'SUCCEEDED', steps: running2.steps, finishedAt: '2026-12-10T10:00:03Z' });

  it('takes the state that is further along', () => {
    expect(newerRun(undefined, pending)).toBe(pending);
    expect(newerRun(pending, running1)).toBe(running1);
    // Same step count, but a running step was upserted to passed.
    expect(newerRun(running1, running2)).toBe(running2);
    expect(newerRun(running2, done)).toBe(done);
  });

  it('never lets an older snapshot overwrite a newer one', () => {
    expect(newerRun(done, running2)).toBe(done);
    expect(newerRun(running2, running1)).toBe(running2);
    expect(newerRun(running1, pending)).toBe(running1);
  });

  it('applies in-place progress of a running step (e.g. a retry)', () => {
    const attempt2 = connectionTest({
      status: 'RUNNING',
      acceptedAt: '2026-12-10T10:00:01Z',
      steps: [step('config.validate', 'passed'), { ...step('serial.open', 'running'), detail: 'Attempt 2/3', at: '2026-12-10T10:00:09Z' }],
    });
    expect(newerRun(running1, attempt2)).toBe(attempt2);
    expect(newerRun(attempt2, running1)).toBe(attempt2);
  });

  it('keeps the first final state', () => {
    const timedOut = connectionTest({ status: 'TIMED_OUT', steps: done.steps, finishedAt: '2026-12-10T10:00:30Z' });
    expect(newerRun(done, timedOut)).toBe(done);
  });

  it('replaces the state when the run changes', () => {
    const other = connectionTest({ id: IDS.otherTest });
    expect(newerRun(done, other)).toBe(other);
  });
});

describe('formatting', () => {
  it('formats durations and metrics', () => {
    expect(formatMs(12)).toBe('12 ms');
    expect(formatMs(1530)).toBe('1.5 s');
    expect(formatMetric('latencyMs', 12)).toEqual({ label: 'Latency', value: '12 ms' });
    expect(formatMetric('registers', 1)).toEqual({ label: 'Registers', value: '1' });
    expect(runDurationMs({ requestedAt: '2026-12-10T10:00:00Z', finishedAt: '2026-12-10T10:00:02.5Z' })).toBe(2500);
    expect(runDurationMs({ requestedAt: '2026-12-10T10:00:00Z', finishedAt: null })).toBeNull();
  });
});
