'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { LoadingState } from '@/components/ui/states';
import { useSession } from '@/hooks/use-session';
import { session } from '@/lib/session';

/**
 * Client-side route guard. Restores the session from the refresh cookie on first load and sends
 * anonymous visitors to /login. The backend enforces authorization on every request regardless.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const { status } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (status === 'loading') void session.refresh();
  }, [status]);

  useEffect(() => {
    if (status === 'anonymous') router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [status, router, pathname]);

  if (status !== 'authenticated') return <LoadingState label="Checking session" className="min-h-dvh" />;
  return <>{children}</>;
}
