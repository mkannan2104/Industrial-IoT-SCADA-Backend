import type { ReactNode } from 'react';
import { AppShell } from '@/components/layout/app-shell';
import { AuthGate } from '@/features/auth/auth-gate';
import { RealtimeBridge } from '@/features/auth/realtime-bridge';

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return (
    <AuthGate>
      <RealtimeBridge />
      <AppShell>{children}</AppShell>
    </AuthGate>
  );
}
