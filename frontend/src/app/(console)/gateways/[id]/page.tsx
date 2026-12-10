'use client';

import { useParams } from 'next/navigation';
import { GatewayDetail } from '@/features/gateways/gateway-detail';

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <GatewayDetail key={id} id={id} />;
}
