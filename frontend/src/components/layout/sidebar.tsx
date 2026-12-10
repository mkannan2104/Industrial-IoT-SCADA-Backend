'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Gauge } from 'lucide-react';
import { useSession } from '@/hooks/use-session';
import { cn } from '@/lib/cn';
import { can } from '@/lib/permissions';
import { NAV_SECTIONS, isActive } from './nav-items';

export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const { user } = useSession();
  return (
    <nav aria-label="Main" className="flex flex-col gap-5 px-3 py-4">
      {NAV_SECTIONS.map((section) => {
        const items = section.items.filter((i) => !i.permission || can(user, i.permission));
        if (items.length === 0) return null;
        return (
          <div key={section.title}>
            <p className="px-2 pb-1.5 text-xs font-medium uppercase tracking-wide text-sidebar-muted">{section.title}</p>
            <ul className="flex flex-col gap-0.5">
              {items.map((item) => {
                const active = isActive(pathname, item.href);
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'flex h-8 items-center gap-2.5 rounded-md px-2 text-base transition-colors',
                        active ? 'bg-sidebar-active font-medium text-white' : 'text-sidebar-text hover:bg-sidebar-active/60 hover:text-white',
                      )}
                    >
                      <item.icon className="size-4" aria-hidden />
                      {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

export function Brand() {
  return (
    <div className="flex h-12 items-center gap-2 border-b border-white/10 px-5">
      <Gauge className="size-4.5 text-sidebar-text" aria-hidden />
      <span className="text-base font-semibold tracking-wide text-white">INDUSTRIX</span>
    </div>
  );
}

export function Sidebar() {
  return (
    <aside className="hidden w-56 shrink-0 flex-col bg-sidebar lg:flex">
      <Brand />
      <div className="flex-1 overflow-y-auto">
        <SidebarNav />
      </div>
      <p className="border-t border-white/10 px-5 py-3 text-xs text-sidebar-muted">Monitoring only — no equipment control</p>
    </aside>
  );
}
