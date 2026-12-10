import type { ReactNode } from 'react';

const layouts = { 1: 'grid-cols-1', 2: 'grid-cols-1 sm:grid-cols-2', 3: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3' };

export function DescriptionList({ items, columns = 3 }: { items: { label: string; value: ReactNode }[]; columns?: 1 | 2 | 3 }) {
  return (
    <dl className={`grid gap-x-6 gap-y-3 ${layouts[columns]}`}>
      {items.map((i) => (
        <div key={i.label} className="min-w-0">
          <dt className="text-sm text-text-subtle">{i.label}</dt>
          <dd className="mt-0.5 break-words text-base text-text">{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}
