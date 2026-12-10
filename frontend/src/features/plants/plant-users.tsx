'use client';

import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { UserPlus } from 'lucide-react';
import type { PlantUserDto, UserDto } from '@industrix/contracts';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DataTable } from '@/components/ui/data-table';
import { FormAlert } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { Badge, StatusBadge } from '@/components/ui/status-badge';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/api-error';
import { qk } from '@/lib/query-keys';
import { useMutationToast } from '../shared/use-mutation-toast';

/** Operators assigned to a plant; administrators see every plant and are not listed. */
export function PlantUsers({ plantId, plantName, canManage }: { plantId: string; plantName: string; canManage: boolean }) {
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: qk.plants.users(plantId), queryFn: ({ signal }) => api.get<PlantUserDto[]>(`/plants/${plantId}/users`, undefined, signal) });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <>
      {canManage && (
        <div className="flex justify-end border-b border-border px-4 py-2.5">
          <Button size="sm" icon={<UserPlus className="size-3.5" />} onClick={() => setEditing(true)} disabled={!q.data}>
            Manage access
          </Button>
        </div>
      )}
      <DataTable
        caption={`Users with access to ${plantName}`}
        rows={q.data}
        loading={q.isLoading}
        rowKey={(u) => u.id}
        empty={<EmptyState title="No operators assigned" description="Administrators can access every plant. Assign operators to give them access." />}
        columns={[
          { key: 'name', header: 'Name', cell: (u) => <span className="font-medium">{u.fullName}</span> },
          { key: 'email', header: 'Email', cell: (u) => u.email },
          { key: 'role', header: 'Role', cell: (u) => <Badge tone="unknown" dot={false}>{u.role === 'ADMIN' ? 'Admin' : 'Operator'}</Badge> },
          { key: 'status', header: 'Status', cell: (u) => <StatusBadge kind="active" value={u.isActive} /> },
        ]}
      />
      {canManage && q.data && <AssignUsersModal open={editing} onOpenChange={setEditing} plantId={plantId} plantName={plantName} assigned={q.data} />}
    </>
  );
}

function AssignUsersModal({ open, onOpenChange, plantId, plantName, assigned }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  plantId: string;
  plantName: string;
  assigned: PlantUserDto[];
}) {
  const params = { role: 'OPERATOR', pageSize: 100, sortBy: 'fullName' };
  const users = useQuery({ queryKey: qk.users.list(params), queryFn: ({ signal }) => api.list<UserDto>('/users', params, signal), enabled: open });
  const initial = useMemo(() => new Set(assigned.map((u) => u.id)), [assigned]);
  const [selected, setSelected] = useState<Set<string>>(initial);
  const [alert, setAlert] = useState<string | null>(null);
  const m = useMutationToast({
    mutationFn: (userIds: string[]) => api.put(`/plants/${plantId}/users`, { userIds }),
    invalidate: [qk.plants.root, qk.users.root],
    success: `Access to ${plantName} updated`,
    toastErrors: false,
  });

  const onOpen = (o: boolean) => {
    if (o) setSelected(new Set(initial));
    setAlert(null);
    onOpenChange(o);
  };
  const toggle = (id: string, on: boolean) => setSelected((s) => {
    const next = new Set(s);
    if (on) next.add(id); else next.delete(id);
    return next;
  });
  const save = async () => {
    setAlert(null);
    try {
      // Keep any administrators that were explicitly assigned; the picker lists operators only.
      const admins = assigned.filter((u) => u.role === 'ADMIN').map((u) => u.id);
      await m.mutateAsync([...new Set([...admins, ...selected])]);
      onOpenChange(false);
    } catch (err) {
      setAlert(errorMessage(err));
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpen}
      title={`Operator access — ${plantName}`}
      description="Selected operators can view this plant's equipment and telemetry."
      footer={
        <>
          <Button onClick={() => onOpen(false)}>Cancel</Button>
          <Button variant="primary" onClick={() => void save()} loading={m.isPending} disabled={!users.data}>Save access</Button>
        </>
      }
    >
      <FormAlert message={alert} />
      {users.isError ? (
        <ErrorState error={users.error} onRetry={() => void users.refetch()} />
      ) : !users.data ? (
        <LoadingState label="Loading operators" />
      ) : users.data.data.length === 0 ? (
        <EmptyState title="No operators exist" description="Create operator accounts on the Users page first." />
      ) : (
        <ul className="flex max-h-80 flex-col divide-y divide-border overflow-y-auto rounded-md border border-border">
          {users.data.data.map((u) => (
            <li key={u.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <Checkbox id={`pu-${u.id}`} checked={selected.has(u.id)} onCheckedChange={(on) => toggle(u.id, on)} label={`${u.fullName} — ${u.email}`} />
              {!u.isActive && <StatusBadge kind="active" value={false} />}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
