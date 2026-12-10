import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';

vi.mock('@/hooks/use-session', () => ({
  useSession: () => ({ status: 'authenticated', accessToken: 't', expiresAt: 0, user: { id: 'o', email: 'o@x.io', fullName: 'Op', role: 'OPERATOR', plantIds: [] } }),
  useCan: () => false,
}));

const { UsersList } = await import('./users-list');
const { AuditLog } = await import('../audit/audit-log');

describe('admin pages for operators', () => {
  it('shows access denied and never requests the admin endpoints', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    renderWithProviders(<UsersList />);
    expect(screen.getByText('Access denied')).toBeInTheDocument();
    renderWithProviders(<AuditLog />);
    expect(screen.getAllByText('Access denied')).toHaveLength(2);
    expect(fetchMock.mock.calls.filter(([u]) => /\/users|\/audit-logs/.test(String(u)))).toHaveLength(0);
    vi.unstubAllGlobals();
  });
});
