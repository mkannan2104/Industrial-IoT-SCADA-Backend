'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Building2, KeyRound, MoreHorizontal, Pencil, Plus, Power, PowerOff } from 'lucide-react';
import type { UserDto } from '@industrix/contracts';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable } from '@/components/ui/data-table';
import { DropdownMenu } from '@/components/ui/dropdown-menu';
import { FilterBar } from '@/components/ui/filter-bar';
import { SearchInput } from '@/components/ui/search-input';
import { Select } from '@/components/ui/select';
import { AccessDenied, EmptyState, ErrorState } from '@/components/ui/states';
import { Badge, StatusBadge } from '@/components/ui/status-badge';
import { TablePagination } from '@/components/ui/table-pagination';
import { useCan, useSession } from '@/hooks/use-session';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { ACTIVE_FILTER } from '../shared/labels';
import { useListState } from '../shared/use-list-state';
import { useMutationToast } from '../shared/use-mutation-toast';
import { AssignPlantsModal, CreateUserModal, EditUserModal, ResetPasswordModal } from './user-forms';

const ROLE_FILTER = [
  { value: 'ADMIN', label: 'Administrators' },
  { value: 'OPERATOR', label: 'Operators' },
];

export function UsersList() {
  const canManage = useCan('users:manage');
  const me = useSession().user;
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<UserDto | null>(null);
  const [resetting, setResetting] = useState<UserDto | null>(null);
  const [assigning, setAssigning] = useState<UserDto | null>(null);
  const [toggling, setToggling] = useState<UserDto | null>(null);
  const { params, setFilter, setPage, setSort, sort } = useListState({ sortBy: 'email' });
  const q = useQuery({ queryKey: qk.users.list(params), queryFn: ({ signal }) => api.list<UserDto>('/users', params, signal), placeholderData: keepPreviousData, enabled: canManage });
  const toggle = useMutationToast({
    mutationFn: (u: UserDto) => api.post(`/users/${u.id}/${u.isActive ? 'deactivate' : 'activate'}`),
    invalidate: [qk.users.root, qk.plants.root],
    success: 'User updated',
    errorTitle: 'Could not change the user state',
  });

  if (!canManage) return <PageContainer><AccessDenied description="Only administrators can manage users." /></PageContainer>;

  return (
    <PageContainer>
      <PageHeader
        title="Users"
        description="Administrators manage everything; operators have read-only access to the plants assigned to them."
        actions={<Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)}>Create user</Button>}
      />
      <Card bodyClassName="p-0">
        <FilterBar>
          <SearchInput value={params.search ?? ''} onChange={(v) => setFilter('search', v)} placeholder="Search email or name" />
          <Select aria-label="Role" placeholder="All roles" options={ROLE_FILTER} value={(params.role as string) ?? ''} onChange={(e) => setFilter('role', e.target.value)} />
          <Select aria-label="State" placeholder="All states" options={ACTIVE_FILTER} value={(params.isActive as string) ?? ''} onChange={(e) => setFilter('isActive', e.target.value)} />
        </FilterBar>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <DataTable
            caption="Users"
            rows={q.data?.data}
            loading={q.isLoading}
            rowKey={(u) => u.id}
            sort={sort}
            onSortChange={setSort}
            empty={<EmptyState title="No users found" description="No users match these filters." />}
            columns={[
              { key: 'name', header: 'Name', sortKey: 'fullName', cell: (u) => <span className="font-medium">{u.fullName}{u.id === me?.id && <span className="ml-1.5 text-sm text-text-subtle">(you)</span>}</span> },
              { key: 'email', header: 'Email', sortKey: 'email', cell: (u) => u.email },
              { key: 'role', header: 'Role', cell: (u) => <Badge tone={u.role === 'ADMIN' ? 'accent' : 'unknown'} dot={false}>{u.role === 'ADMIN' ? 'Admin' : 'Operator'}</Badge> },
              { key: 'plants', header: 'Plants', cell: (u) => (u.role === 'ADMIN' ? <span className="text-text-muted">All plants</span> : u.plants.length === 0 ? <span className="text-text-subtle">None</span> : <span title={u.plants.map((p) => p.name).join(', ')}>{u.plants.length === 1 ? u.plants[0]!.name : `${u.plants.length} plants`}</span>) },
              { key: 'login', header: 'Last sign-in', sortKey: 'lastLoginAt', cell: (u) => <span className="tabular text-text-muted">{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : 'never'}</span> },
              { key: 'active', header: 'State', cell: (u) => <StatusBadge kind="active" value={u.isActive} /> },
              {
                key: 'actions',
                header: <span className="sr-only">Actions</span>,
                align: 'right',
                cell: (u) => {
                  const self = u.id === me?.id;
                  return (
                    <DropdownMenu
                      label={u.email}
                      trigger={<button type="button" aria-label={`Actions for ${u.email}`} className="inline-flex size-7 items-center justify-center rounded-md text-text-muted hover:bg-surface-sunken hover:text-text"><MoreHorizontal className="size-4" aria-hidden /></button>}
                      items={[
                        { label: 'Edit', icon: <Pencil className="size-3.5" />, onSelect: () => setEditing(u) },
                        { label: 'Assign plants', icon: <Building2 className="size-3.5" />, onSelect: () => setAssigning(u), disabled: u.role === 'ADMIN' },
                        { label: 'Reset password', icon: <KeyRound className="size-3.5" />, onSelect: () => setResetting(u) },
                        { label: u.isActive ? 'Deactivate' : 'Activate', icon: u.isActive ? <PowerOff className="size-3.5" /> : <Power className="size-3.5" />, onSelect: () => setToggling(u), tone: u.isActive ? 'danger' : 'default', disabled: self },
                      ]}
                    />
                  );
                },
              },
            ]}
          />
        )}
        <TablePagination meta={q.data?.meta} onPageChange={setPage} />
      </Card>
      <CreateUserModal open={creating} onOpenChange={setCreating} />
      <EditUserModal user={editing} onClose={() => setEditing(null)} isSelf={editing?.id === me?.id} />
      <ResetPasswordModal user={resetting} onClose={() => setResetting(null)} />
      <AssignPlantsModal user={assigning} onClose={() => setAssigning(null)} />
      <ConfirmDialog
        open={!!toggling}
        onOpenChange={(o) => !o && setToggling(null)}
        title={`${toggling?.isActive ? 'Deactivate' : 'Activate'} ${toggling?.email ?? ''}?`}
        description={toggling?.isActive ? 'The user is signed out of every session and cannot sign in until activated again.' : 'The user can sign in again with their current password.'}
        confirmLabel={toggling?.isActive ? 'Deactivate' : 'Activate'}
        tone={toggling?.isActive ? 'danger' : 'primary'}
        onConfirm={() => toggling && toggle.mutateAsync(toggling)}
      />
    </PageContainer>
  );
}
