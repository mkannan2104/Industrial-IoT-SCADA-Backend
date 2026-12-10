'use client';

import { Checkbox as RCheckbox } from 'radix-ui';
import { Check } from 'lucide-react';
import { useId } from 'react';

export interface CheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
  id?: string;
}

export function Checkbox({ checked, onCheckedChange, label, disabled, id }: CheckboxProps) {
  const autoId = useId();
  const cid = id ?? autoId;
  return (
    <div className="inline-flex items-center gap-2">
      <RCheckbox.Root
        id={cid}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(v) => onCheckedChange(v === true)}
        className="flex size-4 items-center justify-center rounded-sm border border-border-strong bg-surface data-[state=checked]:border-accent data-[state=checked]:bg-accent disabled:opacity-50"
      >
        <RCheckbox.Indicator>
          <Check className="size-3 text-accent-fg" aria-hidden />
        </RCheckbox.Indicator>
      </RCheckbox.Root>
      {label && (
        <label htmlFor={cid} className="text-base text-text">
          {label}
        </label>
      )}
    </div>
  );
}
