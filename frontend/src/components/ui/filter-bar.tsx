import type { ReactNode } from 'react';

/** Row of list filters above a table; wraps on small screens. */
export function FilterBar({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-b border-border px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center">
      <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center [&_select]:sm:w-44">{children}</div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}
