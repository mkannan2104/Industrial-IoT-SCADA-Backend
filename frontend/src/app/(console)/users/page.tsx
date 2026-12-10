import type { Metadata } from 'next';
import { UsersList } from '@/features/users/users-list';

export const metadata: Metadata = { title: 'Users' };

export default function Page() {
  return <UsersList />;
}
