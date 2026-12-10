'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Gauge } from 'lucide-react';
import { LoginForm } from '@/features/auth/login-form';
import { useSession } from '@/hooks/use-session';
import { session } from '@/lib/session';

function nextPath(): string {
  const next = new URLSearchParams(window.location.search).get('next');
  // Only same-site relative paths, never protocol-relative URLs.
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

export default function LoginPage() {
  const router = useRouter();
  const { status } = useSession();

  useEffect(() => {
    if (status === 'loading') void session.refresh();
    if (status === 'authenticated') router.replace(nextPath());
  }, [status, router]);

  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-2">
          <Gauge className="size-5 text-accent" aria-hidden />
          <span className="text-lg font-semibold tracking-wide">INDUSTRIX</span>
        </div>
        <div className="rounded-lg border border-border bg-surface p-6 shadow-sm">
          <h1 className="text-xl font-semibold">Sign in</h1>
          <p className="mb-5 mt-1 text-base text-text-muted">Industrial monitoring console</p>
          <LoginForm onLogin={(v) => session.login(v)} />
        </div>
        <p className="mt-4 text-center text-sm text-text-subtle">Monitoring only — no equipment control</p>
      </div>
    </div>
  );
}
