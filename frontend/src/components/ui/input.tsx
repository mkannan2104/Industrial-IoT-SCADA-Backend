import type { InputHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';
import { controlClasses } from './field-styles';

export function Input({ className, ref, ...rest }: InputHTMLAttributes<HTMLInputElement> & { ref?: React.Ref<HTMLInputElement> }) {
  return <input ref={ref} className={cn(controlClasses, className)} {...rest} />;
}
