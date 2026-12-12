'use client';

import { useState } from 'react';
import { Power, PowerOff } from 'lucide-react';
import type { TagDto } from '@industrix/contracts';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { IconButton } from '@/components/ui/icon-button';
import { api } from '@/lib/api';
import { qk } from '@/lib/query-keys';
import { useMutationToast } from '../shared/use-mutation-toast';

/** Compact activate/deactivate control for table rows. */
export function TagActivationMenu({ tag }: { tag: TagDto }) {
  const [open, setOpen] = useState(false);
  const verb = tag.isActive ? 'Deactivate' : 'Activate';
  const m = useMutationToast({
    mutationFn: () => api.post(`/tags/${tag.id}/${tag.isActive ? 'deactivate' : 'activate'}`),
    invalidate: [qk.tags.root, qk.devices.root, qk.gateways.root, ['telemetry']],
    success: `Tag ${tag.key} ${tag.isActive ? 'deactivated' : 'activated'}`,
    errorTitle: `Could not ${verb.toLowerCase()} ${tag.key}`,
  });
  return (
    <>
      <IconButton size="sm" label={`${verb} ${tag.key}`} icon={tag.isActive ? <PowerOff className="size-3.5" /> : <Power className="size-3.5" />} onClick={() => setOpen(true)} />
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`${verb} tag ${tag.key}?`}
        description={tag.isActive ? 'Readings for this tag are rejected until it is activated again. History is kept.' : 'Readings for this tag are accepted again.'}
        confirmLabel={verb}
        tone={tag.isActive ? 'danger' : 'primary'}
        onConfirm={() => m.mutateAsync(undefined)}
      />
    </>
  );
}
