import { FINAL_DIAGNOSTIC_STATUSES, type ConnectionTestDto, type DiagnosticRunStatus } from '@industrix/contracts';

export function isFinal(status: DiagnosticRunStatus): boolean {
  return FINAL_DIAGNOSTIC_STATUSES.includes(status);
}

const RANK: Record<DiagnosticRunStatus, number> = { PENDING: 0, RUNNING: 1, SUCCEEDED: 2, FAILED: 2, TIMED_OUT: 2 };

/** Monotonic progress of a run: status phase, then reported steps, then completed steps. */
function progress(t: ConnectionTestDto): number[] {
  // Last: newest step update, so in-place progress of a running step (e.g. "attempt 2/3") is not lost.
  const latestStep = Math.max(0, ...t.steps.map((s) => Date.parse(s.at) || 0));
  return [RANK[t.status], t.steps.length, t.steps.filter((s) => s.status !== 'running').length, t.acceptedAt ? 1 : 0, latestStep];
}

/**
 * The same run arrives over the socket and from polling, in any order. Returns whichever state is further
 * along, so an older snapshot never overwrites a newer one. The first final state wins.
 */
export function newerRun(current: ConnectionTestDto | undefined, incoming: ConnectionTestDto): ConnectionTestDto {
  if (!current || current.id !== incoming.id) return incoming;
  if (isFinal(current.status)) return current;
  const a = progress(current);
  const b = progress(incoming);
  for (let i = 0; i < a.length; i++) {
    if (b[i]! > a[i]!) return incoming;
    if (b[i]! < a[i]!) return current;
  }
  return current;
}

export function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

/** Wall-clock duration of a finished run, or null while it is still open. */
export function runDurationMs(t: Pick<ConnectionTestDto, 'requestedAt' | 'finishedAt'>): number | null {
  if (!t.finishedAt) return null;
  const ms = Date.parse(t.finishedAt) - Date.parse(t.requestedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

/** "latencyMs" → { label: "Latency", value: "12 ms" }; other metrics are shown with a readable key. */
export function formatMetric(key: string, value: number): { label: string; value: string } {
  const ms = /Ms$/.test(key);
  const base = ms ? key.slice(0, -2) : key;
  const words = base.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  const label = words.charAt(0).toUpperCase() + words.slice(1);
  return { label, value: ms ? formatMs(value) : new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(value) };
}
