import type { ConnectivityStatus, DiagnosticRunStatus, LimitState } from '@industrix/contracts';
import { cn } from '@/lib/cn';
import type { LiveState } from '@/lib/staleness';

type Tone = 'online' | 'offline' | 'unknown' | 'warn' | 'alarm' | 'info' | 'accent';

const tones: Record<Tone, string> = {
  online: 'bg-online-soft text-online border-online/25',
  offline: 'bg-offline-soft text-offline border-offline/25',
  unknown: 'bg-unknown-soft text-unknown border-unknown/25',
  warn: 'bg-warn-soft text-warn border-warn/25',
  alarm: 'bg-alarm-soft text-alarm border-alarm/25',
  info: 'bg-info-soft text-info border-info/20',
  accent: 'bg-accent-soft text-accent border-accent/25',
};

export function Badge({ tone, children, dot = true, className }: { tone: Tone; children: React.ReactNode; dot?: boolean; className?: string }) {
  return (
    <span className={cn('inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded-sm border px-1.5 text-xs font-medium', tones[tone], className)}>
      {dot && <span className="size-1.5 rounded-full bg-current" aria-hidden />}
      {children}
    </span>
  );
}

const connectivity: Record<ConnectivityStatus, { tone: Tone; label: string }> = {
  ONLINE: { tone: 'online', label: 'Online' },
  OFFLINE: { tone: 'offline', label: 'Offline' },
  UNKNOWN: { tone: 'unknown', label: 'Never seen' },
};

const limits: Record<LimitState, { tone: Tone; label: string }> = {
  NORMAL: { tone: 'online', label: 'Normal' },
  WARN_LOW: { tone: 'warn', label: 'Warn low' },
  WARN_HIGH: { tone: 'warn', label: 'Warn high' },
  ALARM_LOW: { tone: 'alarm', label: 'Alarm low' },
  ALARM_HIGH: { tone: 'alarm', label: 'Alarm high' },
};

const live: Record<LiveState, { tone: Tone; label: string }> = {
  LIVE: { tone: 'online', label: 'Live' },
  STALE: { tone: 'warn', label: 'Stale' },
  NO_DATA: { tone: 'unknown', label: 'No data' },
};

const diagnostic: Record<DiagnosticRunStatus, { tone: Tone; label: string }> = {
  PENDING: { tone: 'unknown', label: 'Waiting' },
  RUNNING: { tone: 'accent', label: 'Running' },
  SUCCEEDED: { tone: 'online', label: 'Passed' },
  FAILED: { tone: 'offline', label: 'Failed' },
  TIMED_OUT: { tone: 'warn', label: 'Timed out' },
};

export type StatusBadgeProps =
  | { kind: 'connectivity'; value: ConnectivityStatus }
  | { kind: 'active'; value: boolean }
  | { kind: 'limit'; value: LimitState }
  | { kind: 'live'; value: LiveState }
  | { kind: 'diagnostic'; value: DiagnosticRunStatus };

/** One badge for every status vocabulary in the product, so colours mean the same thing everywhere. */
export function StatusBadge(props: StatusBadgeProps) {
  switch (props.kind) {
    case 'connectivity':
      return <Badge tone={connectivity[props.value].tone}>{connectivity[props.value].label}</Badge>;
    case 'active':
      return props.value ? <Badge tone="info">Active</Badge> : <Badge tone="unknown">Inactive</Badge>;
    case 'limit':
      return <Badge tone={limits[props.value].tone}>{limits[props.value].label}</Badge>;
    case 'live':
      return <Badge tone={live[props.value].tone}>{live[props.value].label}</Badge>;
    case 'diagnostic':
      return <Badge tone={diagnostic[props.value].tone}>{diagnostic[props.value].label}</Badge>;
  }
}
