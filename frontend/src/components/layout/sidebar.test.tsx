import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@industrix/contracts';

vi.mock('next/navigation', () => ({ usePathname: () => '/plants/abc' }));
let currentUser: AuthUser | null = null;
vi.mock('@/hooks/use-session', () => ({
  useSession: () => ({ status: 'authenticated', accessToken: 't', expiresAt: 0, user: currentUser }),
  useCan: () => currentUser?.role === 'ADMIN',
}));

const { SidebarNav } = await import('./sidebar');

describe('SidebarNav permission gating', () => {
  beforeEach(() => {
    currentUser = null;
  });

  it('shows administration entries to administrators', () => {
    currentUser = { id: 'a', email: 'a@x.io', fullName: 'Admin', role: 'ADMIN', plantIds: null };
    render(<SidebarNav />);
    expect(screen.getByRole('link', { name: 'Users' })).toHaveAttribute('href', '/users');
    expect(screen.getByRole('link', { name: 'Audit log' })).toBeInTheDocument();
  });

  it('hides admin-only entries from operators but keeps their own settings', () => {
    currentUser = { id: 'o', email: 'o@x.io', fullName: 'Op', role: 'OPERATOR', plantIds: ['p1'] };
    render(<SidebarNav />);
    expect(screen.queryByRole('link', { name: 'Users' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Audit log' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings' })).toBeInTheDocument();
  });

  it('marks the current section', () => {
    currentUser = { id: 'o', email: 'o@x.io', fullName: 'Op', role: 'OPERATOR', plantIds: [] };
    render(<SidebarNav />);
    expect(screen.getByRole('link', { name: 'Plants' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Overview' })).not.toHaveAttribute('aria-current');
  });

  it('lists live monitoring first, then overview and history & reports', () => {
    currentUser = { id: 'o', email: 'o@x.io', fullName: 'Op', role: 'OPERATOR', plantIds: [] };
    render(<SidebarNav />);
    const labels = screen.getAllByRole('link').map((l) => l.textContent);
    expect(labels.slice(0, 3)).toEqual(['Live monitoring', 'Overview', 'History & reports']);
  });
});
