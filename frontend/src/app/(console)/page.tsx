import type { Metadata } from 'next';
import { Monitoring } from '@/features/telemetry/monitoring';

export const metadata: Metadata = { title: 'Live monitoring' };

export default function Page() {
  return <Monitoring />;
}
