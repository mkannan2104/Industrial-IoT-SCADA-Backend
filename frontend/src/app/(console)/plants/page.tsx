import type { Metadata } from 'next';
import { PlantsList } from '@/features/plants/plants-list';

export const metadata: Metadata = { title: 'Plants' };

export default function Page() {
  return <PlantsList />;
}
