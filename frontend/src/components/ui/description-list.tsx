import type { ReactNode } from 'react';

export function DescriptionList({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((i) => (
        <div key={i.label} className="min-w-0">
          <dt className="text-sm text-text-subtle">{i.label}</dt>
          <dd className="mt-0.5 break-words text-base text-text">{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}
