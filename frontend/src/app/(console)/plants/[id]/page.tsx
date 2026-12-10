'use client';

import { useParams } from 'next/navigation';
import { PlantDetail } from '@/features/plants/plant-detail';

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <PlantDetail key={id} id={id} />;
}
