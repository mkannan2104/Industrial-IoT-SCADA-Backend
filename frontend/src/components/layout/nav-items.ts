import { Activity, ChartLine, Cpu, Factory, LayoutDashboard, ScrollText, Settings, Tags, Users, type LucideIcon } from 'lucide-react';
import type { Permission } from '@/lib/permissions';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  permission?: Permission;
}

export const NAV_SECTIONS: { title: string; items: NavItem[] }[] = [
  {
    title: 'Operations',
    items: [
      { href: '/', label: 'Live monitoring', icon: Activity },
      { href: '/overview', label: 'Overview', icon: LayoutDashboard },
      { href: '/history', label: 'History & reports', icon: ChartLine },
    ],
  },
  {
    title: 'Assets',
    items: [
      { href: '/plants', label: 'Plants', icon: Factory },
      { href: '/devices', label: 'Devices', icon: Cpu },
      { href: '/tags', label: 'Tags', icon: Tags },
    ],
  },
  {
    title: 'Administration',
    items: [
      { href: '/users', label: 'Users', icon: Users, permission: 'users:manage' },
      { href: '/audit', label: 'Audit log', icon: ScrollText, permission: 'audit:view' },
      { href: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

export function isActive(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}
