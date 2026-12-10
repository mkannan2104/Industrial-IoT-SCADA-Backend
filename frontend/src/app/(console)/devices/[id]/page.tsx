'use client';

import { useParams } from 'next/navigation';
import { DeviceDetail } from '@/features/devices/device-detail';

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <DeviceDetail key={id} id={id} />;
}
