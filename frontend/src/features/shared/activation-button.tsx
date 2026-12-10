'use client';

import { useState } from 'react';
import { Power, PowerOff } from 'lucide-react';
import type { QueryKey } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { api } from '@/lib/api';
import { useMutationToast } from './use-mutation-toast';

export type ActivatableResource = 'plants' | 'gateways' | 'devices' | 'tags' | 'users';

const CONSEQUENCES: Record<ActivatableResource, string> = {
  plants: 'Telemetry from its gateways is rejected and operators lose access. History is kept.',
  gateways: 'Its broker account is disabled and disconnected; telemetry is rejected. History is kept.',
  devices: 'Telemetry for this device is rejected. History is kept.',
  tags: 'Readings for this tag are rejected. History is kept.',
  users: 'The user is signed out of every session and cannot sign in.',
};

/** Activate/deactivate with confirmation, shared by every managed resource. */
export function ActivationButton({ resource, id, isActive, name, invalidate }: {
  resource: ActivatableResource;
  id: string;
  isActive: boolean;
  name: string;
  invalidate: QueryKey[];
}) {
  const [open, setOpen] = useState(false);
  const m = useMutationToast({
    mutationFn: () => api.post(`/${resource}/${id}/${isActive ? 'deactivate' : 'activate'}`),
    invalidate,
    success: `${name} ${isActive ? 'deactivated' : 'activated'}`,
    errorTitle: `Could not ${isActive ? 'deactivate' : 'activate'} ${name}`,
  });
  return (
    <>
      <Button variant={isActive ? 'danger' : 'secondary'} icon={isActive ? <PowerOff className="size-3.5" /> : <Power className="size-3.5" />} onClick={() => setOpen(true)}>
        {isActive ? 'Deactivate' : 'Activate'}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`${isActive ? 'Deactivate' : 'Activate'} ${name}?`}
        description={isActive ? CONSEQUENCES[resource] : 'It will be accepted and shown again immediately.'}
        confirmLabel={isActive ? 'Deactivate' : 'Activate'}
        tone={isActive ? 'danger' : 'primary'}
        onConfirm={() => m.mutateAsync(undefined)}
      />
    </>
  );
}
