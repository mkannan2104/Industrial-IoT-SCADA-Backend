'use client';

import { useState } from 'react';
import { ArrowLeftRight } from 'lucide-react';
import type { DataCollectionMode, DeviceDto, DeviceSaveResult } from '@industrix/contracts';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { qk } from '@/lib/query-keys';
import { DATA_COLLECTION_HELP, DATA_COLLECTION_LABELS } from '../shared/labels';
import { useMutationToast } from '../shared/use-mutation-toast';

const MODES: DataCollectionMode[] = ['PLATFORM', 'REMOTE_AGENT'];

/** Radio choice of the data collection mode (create form). Controlled, so the form can react to the mode. */
export function CollectionChoice({ value, onChange, disabled = [], note }: {
  value: DataCollectionMode;
  onChange: (mode: DataCollectionMode) => void;
  /** Modes that cannot be chosen for the current settings (explained by `note`). */
  disabled?: readonly DataCollectionMode[];
  note?: string;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium text-text-muted">Data collection</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {MODES.map((mode) => {
          const id = `dev-collection-${mode}`;
          const checked = value === mode;
          const off = disabled.includes(mode);
          return (
            <label
              key={mode}
              htmlFor={id}
              className={cn(
                'flex gap-2.5 rounded-md border px-3 py-2.5',
                checked ? 'border-accent bg-accent-soft' : 'border-border bg-surface',
                off ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
                !checked && !off && 'hover:bg-surface-muted',
              )}
            >
              <input
                id={id}
                type="radio"
                name="collection"
                value={mode}
                checked={checked}
                disabled={off}
                onChange={() => onChange(mode)}
                aria-describedby={`${id}-help`}
                className="mt-0.5 size-4 shrink-0 accent-[var(--ix-accent)]"
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-base font-medium text-text">{DATA_COLLECTION_LABELS[mode]}</span>
                <span id={`${id}-help`} className="text-sm text-text-muted">{DATA_COLLECTION_HELP[mode]}</span>
              </span>
            </label>
          );
        })}
      </div>
      {note && <p className="text-sm text-text-subtle">{note}</p>}
    </fieldset>
  );
}

function consequence(device: DeviceDto, next: DataCollectionMode) {
  return next === 'REMOTE_AGENT'
    ? `The platform collector stops reading ${device.name}. MQTT credentials are issued for the device and shown only once: an agent near the equipment must run with them to deliver its data and run connection tests.`
    : `The platform collector starts reading ${device.name} directly. The agent credentials are revoked immediately: the device's agent can no longer connect, so stop it.`;
}

/**
 * Current collection mode with a "Change" action (POST /devices/:id/collection) behind a confirmation. Switching to
 * Remote agent returns one-time credentials, handed to `onChanged`; the caller shows them and then drops them.
 */
export function CollectionControl({ device, canChange, onChanged, disabledReason }: {
  device: DeviceDto;
  canChange: boolean;
  onChanged: (result: DeviceSaveResult) => void;
  /** When set, the change action is disabled and this explains why. */
  disabledReason?: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const next: DataCollectionMode = device.collection === 'PLATFORM' ? 'REMOTE_AGENT' : 'PLATFORM';
  const change = useMutationToast<DataCollectionMode, DeviceSaveResult>({
    mutationFn: (collection) => api.post<DeviceSaveResult>(`/devices/${device.id}/collection`, { collection }),
    invalidate: [qk.devices.root, qk.connectionTests.root],
    success: (r) => `${r.device.name} now uses ${DATA_COLLECTION_LABELS[r.device.collection].toLowerCase()}`,
    errorTitle: 'Could not change data collection',
    // Switching to Remote agent returns the new password: keep it out of the mutation cache.
    secretResult: true,
  });
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-base text-text">{DATA_COLLECTION_LABELS[device.collection]}</span>
        {canChange && (
          <Button size="sm" icon={<ArrowLeftRight className="size-3.5" />} disabled={!!disabledReason} onClick={() => setConfirming(true)}>
            Change
          </Button>
        )}
      </div>
      <p className="text-sm text-text-subtle">{canChange && disabledReason ? disabledReason : DATA_COLLECTION_HELP[device.collection]}</p>
      {canChange && (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={`Switch ${device.name} to ${DATA_COLLECTION_LABELS[next]}?`}
          description={consequence(device, next)}
          confirmLabel={next === 'REMOTE_AGENT' ? 'Switch and issue credentials' : 'Switch and revoke credentials'}
          tone={next === 'PLATFORM' ? 'danger' : 'primary'}
          onConfirm={async () => {
            const result = await change.mutateAsync(next);
            // The result may hold the one-time secret: hand it over and clear it from the mutation state.
            change.reset();
            onChanged(result);
          }}
        />
      )}
    </div>
  );
}
