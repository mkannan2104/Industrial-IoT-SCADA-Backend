'use client';

import { Dialog } from 'radix-ui';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';

/** Side panel built on the dialog primitive (focus trap, Escape to close). */
export function Drawer({ open, onOpenChange, title, children, side = 'left' }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  side?: 'left' | 'right';
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content className={`fixed inset-y-0 ${side === 'left' ? 'left-0' : 'right-0'} z-50 flex w-72 max-w-[85vw] flex-col bg-sidebar shadow-md`}>
          <div className="flex items-center justify-between px-4 py-3">
            <Dialog.Title className="text-base font-semibold text-sidebar-text">{title}</Dialog.Title>
            <Dialog.Description className="sr-only">{title}</Dialog.Description>
            <Dialog.Close className="rounded-md p-1 text-sidebar-muted hover:text-white" aria-label="Close menu">
              <X className="size-4" aria-hidden />
            </Dialog.Close>
          </div>
          <div className="flex-1 overflow-y-auto">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
