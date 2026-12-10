'use client';

import { DropdownMenu as RMenu } from 'radix-ui';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  tone?: 'default' | 'danger';
  disabled?: boolean;
}

export function DropdownMenu({ trigger, items, label, align = 'end' }: { trigger: ReactNode; items: MenuItem[]; label?: ReactNode; align?: 'start' | 'end' }) {
  return (
    <RMenu.Root>
      <RMenu.Trigger asChild>{trigger}</RMenu.Trigger>
      <RMenu.Portal>
        <RMenu.Content align={align} sideOffset={4} className="z-50 min-w-48 rounded-md border border-border bg-surface p-1 shadow-md">
          {label && <RMenu.Label className="px-2 py-1.5 text-sm text-text-subtle">{label}</RMenu.Label>}
          {label && <RMenu.Separator className="my-1 h-px bg-border" />}
          {items.map((item) => (
            <RMenu.Item
              key={item.label}
              disabled={item.disabled}
              onSelect={item.onSelect}
              className={cn(
                'flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-base outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-surface-sunken',
                item.tone === 'danger' ? 'text-offline' : 'text-text',
              )}
            >
              {item.icon}
              {item.label}
            </RMenu.Item>
          ))}
        </RMenu.Content>
      </RMenu.Portal>
    </RMenu.Root>
  );
}
