'use client';

import { describeProtocolConfig, type ConnectionTestDto, type DeviceProtocol, type DiagnosticStepDto, type ProtocolConfig } from '@industrix/contracts';
import { AlertTriangle, CheckCircle2, Clock, Loader2, MinusCircle, RotateCw, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { DescriptionList } from '@/components/ui/description-list';
import { Modal } from '@/components/ui/modal';
import { LoadingState } from '@/components/ui/states';
import { StatusBadge } from '@/components/ui/status-badge';
import { useNow } from '@/hooks/use-now';
import { ApiError, errorMessage } from '@/lib/api-error';
import { cn } from '@/lib/cn';
import { formatTime } from '@/lib/format';
import { PROTOCOL_FIELDS } from '../devices/protocol-fields';
import { PROTOCOL_LABELS } from '../shared/labels';
import { formatMetric, formatMs, isFinal, runDurationMs } from './run-state';
import { TROUBLESHOOTING, errorDescription } from './troubleshooting';
import { useLiveConnectionTest, type ConnectionTestRunner } from './use-connection-test';

export interface ConnectionTestContext {
  /** Gateway code (or label) shown until the run itself is known. */
  gateway: string;
  protocol: DeviceProtocol;
  config: ProtocolConfig;
  /** Device code; null when testing unsaved settings. */
  device: string | null;
  /** What the test reads, as selected, until the run reports its own description. */
  target?: string;
}

type Tone = 'neutral' | 'success' | 'danger' | 'warn';

const bannerTones: Record<Tone, string> = {
  neutral: 'border-border bg-surface-muted',
  success: 'border-online/30 bg-online-soft',
  danger: 'border-offline/30 bg-offline-soft',
  warn: 'border-warn/40 bg-warn-soft',
};

function Banner({ tone, icon, title, children }: { tone: Tone; icon: ReactNode; title: ReactNode; children?: ReactNode }) {
  return (
    <div role="status" className={cn('flex gap-3 rounded-md border px-3 py-2.5', bannerTones[tone])}>
      <div className="mt-0.5 shrink-0">{icon}</div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p className="text-base font-medium text-text">{title}</p>
        {children}
      </div>
    </div>
  );
}

/** Ticks every second; only mounted while a run is open. */
function Elapsed({ test }: { test: ConnectionTestDto }) {
  const now = useNow(1_000);
  const elapsed = Math.max(0, now - Date.parse(test.requestedAt));
  const left = Date.parse(test.expiresAt) - now;
  return (
    <p className="tabular text-sm text-text-muted">
      Elapsed {Math.floor(elapsed / 1000)} s · deadline {formatTime(test.expiresAt)}{' '}
      {left > 0 ? `(${Math.ceil(left / 1000)} s left)` : '(passed — closing the run)'}
    </p>
  );
}

function Guidance({ code }: { code: string }) {
  const tips = TROUBLESHOOTING[code];
  if (!tips) return null;
  return (
    <div>
      <p className="text-sm font-medium text-text-muted">What to check</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-text">
        {tips.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </div>
  );
}

function FailureDetails({ error }: { error: NonNullable<ConnectionTestDto['error']> }) {
  const known = errorDescription(error.code);
  return (
    <>
      <p className="text-sm text-text">
        <span className="mr-2 rounded-sm bg-surface px-1.5 py-0.5 font-mono text-xs text-text-muted">{error.code}</span>
        {error.message}
      </p>
      {known && known !== error.message && <p className="text-sm text-text-muted">{known}.</p>}
      {error.hint && (
        <p className="text-sm text-text">
          <span className="font-medium">Gateway hint: </span>
          {error.hint}
        </p>
      )}
      <Guidance code={error.code} />
    </>
  );
}

function RunBanner({ test }: { test: ConnectionTestDto }) {
  switch (test.status) {
    case 'PENDING':
      return (
        <Banner tone="neutral" icon={<Clock className="size-4 text-text-subtle" aria-hidden />} title={`Waiting for gateway ${test.gateway.code} to accept the test`}>
          <Elapsed test={test} />
        </Banner>
      );
    case 'RUNNING':
      return (
        <Banner tone="neutral" icon={<Loader2 className="size-4 animate-spin text-accent" aria-hidden />} title={`Running on gateway ${test.gateway.code}`}>
          <Elapsed test={test} />
        </Banner>
      );
    case 'SUCCEEDED': {
      const metrics = Object.entries(test.metrics).map(([k, v]) => formatMetric(k, v));
      const duration = runDurationMs(test);
      return (
        <Banner tone="success" icon={<CheckCircle2 className="size-4 text-online" aria-hidden />} title="Connection OK">
          {test.summary && <p className="text-sm text-text">{test.summary}</p>}
          {(metrics.length > 0 || duration !== null) && (
            <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
              {metrics.map((m) => (
                <div key={m.label} className="flex gap-1.5">
                  <dt className="text-text-muted">{m.label}</dt>
                  <dd className="tabular font-medium text-text">{m.value}</dd>
                </div>
              ))}
              {duration !== null && (
                <div className="flex gap-1.5">
                  <dt className="text-text-muted">Total time</dt>
                  <dd className="tabular font-medium text-text">{formatMs(duration)}</dd>
                </div>
              )}
            </dl>
          )}
        </Banner>
      );
    }
    case 'FAILED':
      return (
        <Banner tone="danger" icon={<XCircle className="size-4 text-offline" aria-hidden />} title="Connection failed">
          {test.summary && <p className="text-sm text-text">{test.summary}</p>}
          {test.error && <FailureDetails error={test.error} />}
        </Banner>
      );
    case 'TIMED_OUT':
      return (
        <Banner tone="warn" icon={<Clock className="size-4 text-warn" aria-hidden />} title="No answer from the gateway">
          <p className="text-sm text-text">
            {test.acceptedAt
              ? `The gateway accepted the test but did not report a result before the deadline (${formatTime(test.expiresAt)}).`
              : `The gateway did not acknowledge the request before the deadline (${formatTime(test.expiresAt)}). It may be offline, or its firmware may not support connection tests.`}
          </p>
          {test.error && <FailureDetails error={test.error} />}
        </Banner>
      );
  }
}

const STEP_ICONS: Record<DiagnosticStepDto['status'], { icon: ReactNode; label: string }> = {
  running: { icon: <Loader2 className="size-4 animate-spin text-accent" aria-hidden />, label: 'Running' },
  passed: { icon: <CheckCircle2 className="size-4 text-online" aria-hidden />, label: 'Passed' },
  failed: { icon: <XCircle className="size-4 text-offline" aria-hidden />, label: 'Failed' },
  skipped: { icon: <MinusCircle className="size-4 text-text-subtle" aria-hidden />, label: 'Skipped' },
};

function StepList({ steps }: { steps: DiagnosticStepDto[] }) {
  if (steps.length === 0) return null;
  return (
    <ol aria-label="Test steps" className="divide-y divide-border rounded-md border border-border">
      {steps.map((s) => (
        <li key={s.key} className="flex items-start gap-3 px-3 py-2" data-status={s.status}>
          <span className="mt-0.5 shrink-0">
            {STEP_ICONS[s.status].icon}
            <span className="sr-only">{STEP_ICONS[s.status].label}: </span>
          </span>
          <div className="min-w-0 flex-1">
            <p className={cn('text-base', s.status === 'skipped' ? 'text-text-subtle' : 'text-text')}>{s.label}</p>
            {s.detail && <p className="break-words font-mono text-sm text-text-muted">{s.detail}</p>}
          </div>
          {s.durationMs !== null && <span className="tabular shrink-0 text-sm text-text-subtle">{formatMs(s.durationMs)}</span>}
        </li>
      ))}
    </ol>
  );
}

function issueLabel(path: string, protocol: DeviceProtocol): string {
  const field = path.startsWith('protocolConfig.') ? path.slice('protocolConfig.'.length) : null;
  if (field === null) return path;
  return PROTOCOL_FIELDS[protocol].find((f) => f.name === field)?.label ?? field;
}

function runningTestId(err: ApiError): string | null {
  const d = err.details;
  if (d && typeof d === 'object' && !Array.isArray(d) && typeof (d as { testId?: unknown }).testId === 'string') return (d as { testId: string }).testId;
  return null;
}

/** Errors from POST /connection-tests: the test never started. */
function StartError({ error, protocol, onShowRunning }: { error: unknown; protocol: DeviceProtocol; onShowRunning: (id: string) => void }) {
  const icon = <AlertTriangle className="size-4 text-offline" aria-hidden />;
  if (error instanceof ApiError) {
    if (error.code === 'GATEWAY_OFFLINE') {
      return (
        <Banner tone="danger" icon={icon} title="Gateway is offline">
          <p className="text-sm text-text">Connection tests run on the gateway, so it must be online. Check the gateway power, network and broker connection, then try again.</p>
        </Banner>
      );
    }
    if (error.code === 'TEST_IN_PROGRESS') {
      const id = runningTestId(error);
      return (
        <Banner tone="warn" icon={<Clock className="size-4 text-warn" aria-hidden />} title="A test is already running on this gateway">
          <p className="text-sm text-text">The gateway runs one test at a time. Wait for it to finish, then run again.</p>
          {id && (
            <div>
              <Button size="sm" onClick={() => onShowRunning(id)}>Show running test</Button>
            </div>
          )}
        </Banner>
      );
    }
    if (error.code === 'BROKER_UNAVAILABLE') {
      return (
        <Banner tone="danger" icon={icon} title="Broker unavailable">
          <p className="text-sm text-text">The platform could not reach the MQTT broker to send the request to the gateway. Try again shortly.</p>
        </Banner>
      );
    }
    if (error.status === 400 && error.fieldIssues.length > 0) {
      return (
        <Banner tone="danger" icon={icon} title="Settings rejected">
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-text">
            {error.fieldIssues.map((i) => (
              <li key={`${i.path}:${i.message}`}>
                <span className="font-medium">{issueLabel(i.path, protocol)}:</span> {i.message}
              </li>
            ))}
          </ul>
        </Banner>
      );
    }
    if (error.status === 404) {
      return (
        <Banner tone="danger" icon={icon} title="Not found">
          <p className="text-sm text-text">The device or gateway no longer exists, or you no longer have access to its plant.</p>
        </Banner>
      );
    }
  }
  return (
    <Banner tone="danger" icon={icon} title="Could not start the test">
      <p className="text-sm text-text">{errorMessage(error)}</p>
    </Banner>
  );
}

function RunContext({ test, context }: { test: ConnectionTestDto | undefined; context: ConnectionTestContext }) {
  const protocol = test?.protocol ?? context.protocol;
  const config = test?.config ?? context.config;
  const device = test ? (test.device?.code ?? null) : context.device;
  const target = test?.target ?? context.target;
  return (
    <div className="flex flex-col gap-3">
      <DescriptionList
        columns={2}
        items={[
          { label: 'Gateway', value: <span className="font-mono">{test?.gateway.code ?? context.gateway}</span> },
          { label: 'Device', value: device ? <span className="font-mono">{device}</span> : 'Unsaved settings' },
          { label: 'Protocol', value: PROTOCOL_LABELS[protocol] },
          { label: 'Settings', value: <span className="font-mono text-sm">{describeProtocolConfig(protocol, config)}</span> },
        ]}
      />
      {target && (
        <p className="break-words text-base text-text">
          <span className="text-sm text-text-subtle">Reads: </span>
          <span className="font-mono text-sm">{target}</span>
        </p>
      )}
    </div>
  );
}

/**
 * Live view of a gateway-executed connection test: context, state banner and the steps as the gateway reports
 * them. Start errors (gateway offline, test in progress, …) are shown in place.
 */
export function ConnectionTestDialog({ open, onOpenChange, runner, context }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runner: ConnectionTestRunner;
  context: ConnectionTestContext;
}) {
  const live = useLiveConnectionTest(open ? runner.testId : null);
  const test = runner.testId ? live.data : undefined;
  const finished = test ? isFinal(test.status) : false;
  const canRerun = !!runner.request && !runner.start.isPending && (runner.start.isError || finished);

  let body: ReactNode;
  if (runner.start.isPending) {
    body = <Banner tone="neutral" icon={<Loader2 className="size-4 animate-spin text-text-subtle" aria-hidden />} title="Sending the request to the gateway…" />;
  } else if (runner.start.isError) {
    body = <StartError error={runner.start.error} protocol={context.protocol} onShowRunning={(id) => runner.show(id)} />;
  } else if (test) {
    body = (
      <>
        <RunBanner test={test} />
        <div aria-live="polite">
          <StepList steps={test.steps} />
        </div>
      </>
    );
  } else if (live.isError) {
    body = (
      <Banner tone="danger" icon={<AlertTriangle className="size-4 text-offline" aria-hidden />} title="Could not load the test">
        <p className="text-sm text-text">{errorMessage(live.error)}</p>
      </Banner>
    );
  } else {
    body = <LoadingState label="Loading test" className="py-6" />;
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Connection test"
      description="Executed by the edge gateway with read-only requests; nothing is written to the device."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Close</Button>
          {canRerun && (
            <Button variant="primary" icon={<RotateCw className="size-3.5" />} onClick={() => runner.request && runner.run(runner.request)}>
              Run again
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <RunContext test={test} context={context} />
          </div>
          {test && <StatusBadge kind="diagnostic" value={test.status} />}
        </div>
        {body}
      </div>
    </Modal>
  );
}
