'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { LogOut, Menu, Settings, User } from 'lucide-react';
import { Drawer } from '@/components/ui/drawer';
import { DropdownMenu } from '@/components/ui/dropdown-menu';
import { IconButton } from '@/components/ui/icon-button';
import { Tooltip } from '@/components/ui/tooltip';
import { useRealtimeStatus } from '@/hooks/use-realtime';
import { useSession } from '@/hooks/use-session';
import { cn } from '@/lib/cn';
import { session } from '@/lib/session';
import { SidebarNav } from './sidebar';

const STATUS_TEXT = {
  idle: 'Realtime idle',
  connecting: 'Connecting to realtime updates',
  connected: 'Realtime updates connected',
  disconnected: 'Realtime updates disconnected — reconnecting',
} as const;

function RealtimeIndicator() {
  const status = useRealtimeStatus();
  return (
    <Tooltip content={STATUS_TEXT[status]}>
      <span className="inline-flex items-center gap-1.5 text-sm text-text-muted" role="status">
        <span className={cn('size-2 rounded-full', status === 'connected' ? 'bg-online' : status === 'disconnected' ? 'bg-offline' : 'bg-unknown')} aria-hidden />
        <span className="hidden sm:inline">{status === 'connected' ? 'Live' : status === 'disconnected' ? 'Reconnecting' : 'Connecting'}</span>
        <span className="sr-only">{STATUS_TEXT[status]}</span>
      </span>
    </Tooltip>
  );
}

export function Header() {
  const { user } = useSession();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4">
      <div className="flex items-center gap-2">
        <IconButton className="lg:hidden" label="Open navigation" icon={<Menu className="size-4.5" />} onClick={() => setMenuOpen(true)} />
        <span className="text-base font-semibold lg:hidden">INDUSTRIX</span>
      </div>
      <div className="flex items-center gap-4">
        <RealtimeIndicator />
        <DropdownMenu
          label={
            <span>
              <span className="block font-medium text-text">{user?.fullName}</span>
              <span className="block text-xs">{user?.email}</span>
            </span>
          }
          trigger={
            <button type="button" className="inline-flex h-8 items-center gap-2 rounded-md px-2 text-base text-text hover:bg-surface-sunken" aria-label="Account menu">
              <User className="size-4 text-text-subtle" aria-hidden />
              <span className="hidden sm:inline">{user?.fullName}</span>
              <span className="rounded-sm bg-surface-sunken px-1.5 text-xs text-text-muted">{user?.role === 'ADMIN' ? 'Admin' : 'Operator'}</span>
            </button>
          }
          items={[
            { label: 'Settings', icon: <Settings className="size-4" />, onSelect: () => router.push('/settings') },
            {
              label: 'Sign out',
              icon: <LogOut className="size-4" />,
              onSelect: () => {
                void session.logout().finally(() => router.replace('/login'));
              },
            },
          ]}
        />
      </div>
      <Drawer open={menuOpen} onOpenChange={setMenuOpen} title="INDUSTRIX">
        <SidebarNav onNavigate={() => setMenuOpen(false)} />
        <p className="px-5 py-3 text-xs text-sidebar-muted">Monitoring only — no equipment control</p>
      </Drawer>
    </header>
  );
}
