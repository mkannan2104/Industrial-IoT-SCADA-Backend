import type { Metadata } from 'next';
import { TagsList } from '@/features/tags/tags-list';

export const metadata: Metadata = { title: 'Tags' };

export default function Page() {
  return <TagsList />;
}
