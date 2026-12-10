import type { Metadata } from 'next';
import { GatewaysList } from '@/features/gateways/gateways-list';

export const metadata: Metadata = { title: 'Gateways' };

export default function Page() {
  return <GatewaysList />;
}
