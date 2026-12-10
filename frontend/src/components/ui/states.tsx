import { AlertTriangle, Inbox, Loader2, Lock, SearchX } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Button } from './button';

function StateFrame({ icon, title, description, action, className }: { icon: ReactNode; title: string; description?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 px-6 py-12 text-center', className)}>
      <div className="flex size-9 items-center justify-center rounded-full bg-surface-sunken text-text-subtle">{icon}</div>
      <h3 className="text-lg font-medium text-text">{title}</h3>
      {description && <p className="max-w-md text-base text-text-muted">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function EmptyState({ title, description, action, className }: { title: string; description?: ReactNode; action?: ReactNode; className?: string }) {
  return <StateFrame icon={<Inbox className="size-4.5" aria-hidden />} title={title} description={description} action={action} className={className} />;
}

export function ErrorState({ error, onRetry, title = 'Could not load data', className }: { error?: unknown; onRetry?: () => void; title?: string; className?: string }) {
  const message = error instanceof Error ? error.message : undefined;
  return (
    <div role="alert">
      <StateFrame
        icon={<AlertTriangle className="size-4.5 text-offline" aria-hidden />}
        title={title}
        description={message}
        action={onRetry && <Button onClick={onRetry}>Retry</Button>}
        className={className}
      />
    </div>
  );
}

export function LoadingState({ label = 'Loading', className }: { label?: string; className?: string }) {
  return (
    <div role="status" className={cn('flex items-center justify-center gap-2 py-12 text-base text-text-muted', className)}>
      <Loader2 className="size-4 animate-spin" aria-hidden />
      {label}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('animate-pulse rounded-md bg-surface-sunken', className)} />;
}

export function AccessDenied({ description = 'Your role does not allow access to this page.' }: { description?: string }) {
  return <StateFrame icon={<Lock className="size-4.5" aria-hidden />} title="Access denied" description={description} />;
}

export function NotFound({ title = 'Not found', description, action }: { title?: string; description?: string; action?: ReactNode }) {
  return <StateFrame icon={<SearchX className="size-4.5" aria-hidden />} title={title} description={description} action={action} />;
}
