import { ChevronDown } from 'lucide-react';
import type { SelectHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';
import { controlClasses } from './field-styles';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  options: SelectOption[];
  /** Adds a first option with an empty value (e.g. "All plants"). */
  placeholder?: string;
  ref?: React.Ref<HTMLSelectElement>;
}

/**
 * Native select styled with the design tokens: fully keyboard and screen-reader accessible and works
 * directly with react-hook-form `register`.
 */
export function Select({ options, placeholder, className, ref, ...rest }: SelectProps) {
  return (
    <div className={cn('relative', className)}>
      <select ref={ref} className={cn(controlClasses, 'appearance-none pr-8')} {...rest}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-text-subtle" aria-hidden />
    </div>
  );
}
