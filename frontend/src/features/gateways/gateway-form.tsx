'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { createGatewaySchema, updateGatewaySchema, type GatewayDto, type GatewayWithCredentials } from '@industrix/contracts';
import { Button } from '@/components/ui/button';
import { FormAlert, FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { applyApiError, useFormAlert } from '@/hooks/use-api-form';
import { api } from '@/lib/api';
import { qk } from '@/lib/query-keys';
import { numberInput } from '../shared/form-values';
import { KeyValueEditor, toRecord, toRows, validateRows, type KeyValueRow } from '../shared/key-value-editor';
import { usePlantOptions } from '../shared/options';
import { useMutationToast } from '../shared/use-mutation-toast';

type Values = z.input<typeof createGatewaySchema>;
type Output = z.output<typeof createGatewaySchema>;
const FIELDS = ['plantId', 'code', 'name', 'description', 'offlineTimeoutSeconds', 'metadata'] as const;

/** Metadata keys under `reported.` are written by the gateway itself and are not edited here. */
const isReported = (k: string) => k.startsWith('reported.');

export function GatewayFormModal({ open, onOpenChange, gateway, defaultPlantId, onCreated }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  gateway?: GatewayDto;
  defaultPlantId?: string;
  onCreated?: (result: GatewayWithCredentials) => void;
}) {
  const editing = !!gateway;
  const plants = usePlantOptions(true, open && !editing);
  const [alert, setAlert] = useFormAlert();
  const ownMetadata = Object.fromEntries(Object.entries(gateway?.metadata ?? {}).filter(([k]) => !isReported(k)));
  const [meta, setMeta] = useState<KeyValueRow[]>(() => toRows(ownMetadata));
  const form = useForm<Values, unknown, Output>({
    resolver: zodResolver(createGatewaySchema),
    values: {
      plantId: gateway?.plant.id ?? defaultPlantId ?? '',
      code: gateway?.code ?? '',
      name: gateway?.name ?? '',
      description: gateway?.description ?? '',
      offlineTimeoutSeconds: gateway?.offlineTimeoutSeconds ?? undefined,
      metadata: {},
    },
  });
  const m = useMutationToast({
    mutationFn: async (v: Output): Promise<GatewayWithCredentials | GatewayDto> => {
      if (!editing) {
        return api.post<GatewayWithCredentials>('/gateways', { ...v, description: v.description || undefined });
      }
      const reported = Object.fromEntries(Object.entries(gateway.metadata).filter(([k]) => isReported(k)));
      return api.patch<GatewayDto>(`/gateways/${gateway.id}`, updateGatewaySchema.parse({
        name: v.name,
        description: v.description ? v.description : null,
        offlineTimeoutSeconds: v.offlineTimeoutSeconds ?? null,
        metadata: { ...reported, ...v.metadata },
      }));
    },
    invalidate: [qk.gateways.root, qk.plants.root, ['dashboard']],
    success: editing ? 'Gateway updated' : 'Gateway registered',
    toastErrors: false,
  });
  const { register, formState: { errors, isSubmitting } } = form;

  const onOpen = (o: boolean) => {
    if (o) setMeta(toRows(ownMetadata));
    setAlert(null);
    onOpenChange(o);
  };

  const submit = form.handleSubmit(async (v) => {
    setAlert(null);
    const metaError = validateRows(meta);
    if (metaError) {
      setAlert(`Metadata: ${metaError}`);
      return;
    }
    if (Object.keys(toRecord(meta)).some(isReported)) {
      setAlert('Metadata: keys starting with "reported." are reserved for values the gateway reports');
      return;
    }
    try {
      const result = await m.mutateAsync({ ...v, metadata: toRecord(meta) });
      onOpenChange(false);
      form.reset();
      setMeta([]);
      if (!editing && onCreated) onCreated(result as GatewayWithCredentials);
    } catch (err) {
      setAlert(applyApiError(err, form.setError, FIELDS));
    }
  });

  return (
    <Modal
      open={open}
      onOpenChange={onOpen}
      size="lg"
      title={editing ? `Edit ${gateway.name}` : 'Register gateway'}
      description={editing ? 'Plant and code are part of the gateway’s MQTT identity and cannot be changed.' : 'MQTT credentials are generated on registration and shown once.'}
      footer={
        <>
          <Button onClick={() => onOpen(false)}>Cancel</Button>
          <Button variant="primary" type="submit" form="gateway-form" loading={isSubmitting}>{editing ? 'Save changes' : 'Register gateway'}</Button>
        </>
      }
    >
      <form id="gateway-form" onSubmit={submit} noValidate className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><FormAlert message={alert} /></div>
        <FormField label="Plant" htmlFor="gw-plant" error={errors.plantId?.message} required>
          {editing ? (
            <Input id="gw-plant" readOnly value={`${gateway.plant.name} (${gateway.plant.code})`} />
          ) : (
            <Select id="gw-plant" placeholder={plants.isLoading ? 'Loading…' : 'Select a plant'} options={plants.options} aria-invalid={!!errors.plantId} {...register('plantId')} />
          )}
        </FormField>
        <FormField label="Code" htmlFor="gw-code" error={errors.code?.message} required hint="Used in the MQTT topic, e.g. GW-01">
          <Input id="gw-code" readOnly={editing} aria-invalid={!!errors.code} {...register('code')} />
        </FormField>
        <FormField label="Name" htmlFor="gw-name" error={errors.name?.message} required>
          <Input id="gw-name" aria-invalid={!!errors.name} {...register('name')} />
        </FormField>
        <FormField label="Offline timeout (s)" htmlFor="gw-timeout" error={errors.offlineTimeoutSeconds?.message} hint="Blank uses the platform default">
          <Input id="gw-timeout" type="number" min={10} max={86400} inputMode="numeric" aria-invalid={!!errors.offlineTimeoutSeconds} {...register('offlineTimeoutSeconds', numberInput)} />
        </FormField>
        <FormField label="Description" htmlFor="gw-desc" error={errors.description?.message} className="sm:col-span-2">
          <Textarea id="gw-desc" {...register('description')} />
        </FormField>
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <span className="text-sm font-medium text-text-muted">Metadata</span>
          <p className="text-sm text-text-subtle">Free-form labels such as rack, firmware channel or IP address. Values reported by the gateway appear as reported.* and are kept.</p>
          <KeyValueEditor label="Metadata" rows={meta} onChange={setMeta} addLabel="Add metadata" />
        </div>
      </form>
    </Modal>
  );
}
