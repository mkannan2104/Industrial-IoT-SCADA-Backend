'use client';

import { Switch as RSwitch } from 'radix-ui';
import { useId } from 'react';

export function Switch({ checked, onCheckedChange, label, disabled }: { checked: boolean; onCheckedChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="inline-flex items-center gap-2">
      <RSwitch.Root
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        className="relative h-4.5 w-8 rounded-full bg-border-strong transition-colors data-[state=checked]:bg-accent disabled:opacity-50"
      >
        <RSwitch.Thumb className="block size-3.5 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-4" />
      </RSwitch.Root>
      <label htmlFor={id} className="text-base text-text">
        {label}
      </label>
    </div>
  );
}
