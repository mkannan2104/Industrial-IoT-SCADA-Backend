import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function FormError({ id, message }: { id?: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-sm text-offline">
      {message}
    </p>
  );
}

export interface FormFieldProps {
  label: string;
  htmlFor: string;
  error?: string;
  hint?: string;
  required?: boolean;
  className?: string;
  children: ReactNode;
}

/** Label + control + hint/error. Controls should set aria-invalid and aria-describedby={`${htmlFor}-error`}. */
export function FormField({ label, htmlFor, error, hint, required, className, children }: FormFieldProps) {
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label htmlFor={htmlFor} className="text-sm font-medium text-text-muted">
        {label}
        {required && <span className="ml-0.5 text-text-subtle">(required)</span>}
      </label>
      {children}
      {error ? <FormError id={`${htmlFor}-error`} message={error} /> : hint ? <p className="text-sm text-text-subtle">{hint}</p> : null}
    </div>
  );
}

/** Banner for errors that do not belong to a single field. */
export function FormAlert({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <div role="alert" className="rounded-md border border-offline/30 bg-offline-soft px-3 py-2 text-sm text-offline">
      {message}
    </div>
  );
}
