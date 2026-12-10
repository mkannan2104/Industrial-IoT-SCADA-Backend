'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { createPlantSchema, updatePlantSchema, type PlantDto } from '@industrix/contracts';
import { Button } from '@/components/ui/button';
import { FormAlert, FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { applyApiError, useFormAlert } from '@/hooks/use-api-form';
import { api } from '@/lib/api';
import { qk } from '@/lib/query-keys';
import { blanksToNull, dropBlanks } from '../shared/form-values';
import { useMutationToast } from '../shared/use-mutation-toast';

type Values = z.input<typeof createPlantSchema>;
const FIELDS = ['code', 'name', 'description', 'location', 'timezone'] as const;

export function PlantFormModal({ open, onOpenChange, plant }: { open: boolean; onOpenChange: (o: boolean) => void; plant?: PlantDto }) {
  const editing = !!plant;
  const [alert, setAlert] = useFormAlert();
  const form = useForm<Values>({
    resolver: zodResolver(editing ? (createPlantSchema.extend({ code: z.string() }) as typeof createPlantSchema) : createPlantSchema),
    values: {
      code: plant?.code ?? '',
      name: plant?.name ?? '',
      description: plant?.description ?? '',
      location: plant?.location ?? '',
      timezone: plant?.timezone ?? (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC'),
    },
  });
  const m = useMutationToast({
    mutationFn: async (v: Values) => {
      if (!editing) return api.post<PlantDto>('/plants', dropBlanks(v));
      const { code: _code, ...rest } = v;
      void _code;
      return api.patch<PlantDto>(`/plants/${plant.id}`, updatePlantSchema.parse(blanksToNull(rest)));
    },
    invalidate: [qk.plants.root, ['dashboard']],
    success: (p) => `Plant ${p.name} ${editing ? 'updated' : 'created'}`,
    toastErrors: false,
  });
  const { register, formState: { errors, isSubmitting } } = form;

  const submit = form.handleSubmit(async (v) => {
    setAlert(null);
    try {
      await m.mutateAsync(v);
      onOpenChange(false);
      form.reset();
    } catch (err) {
      setAlert(applyApiError(err, form.setError, FIELDS));
    }
  });

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? `Edit ${plant.name}` : 'Create plant'}
      description={editing ? 'The plant code is part of every MQTT topic and cannot be changed.' : 'The code identifies the plant in MQTT topics and cannot be changed later.'}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" type="submit" form="plant-form" loading={isSubmitting}>
            {editing ? 'Save changes' : 'Create plant'}
          </Button>
        </>
      }
    >
      <form id="plant-form" onSubmit={submit} noValidate className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormAlert message={alert} />
        </div>
        <FormField label="Code" htmlFor="plant-code" error={errors.code?.message} required hint="e.g. PLANT-A">
          <Input id="plant-code" disabled={editing} aria-invalid={!!errors.code} {...register('code')} />
        </FormField>
        <FormField label="Name" htmlFor="plant-name" error={errors.name?.message} required>
          <Input id="plant-name" aria-invalid={!!errors.name} {...register('name')} />
        </FormField>
        <FormField label="Location" htmlFor="plant-location" error={errors.location?.message}>
          <Input id="plant-location" {...register('location')} />
        </FormField>
        <FormField label="Time zone" htmlFor="plant-tz" error={errors.timezone?.message} hint="IANA name, e.g. Europe/Berlin">
          <Input id="plant-tz" aria-invalid={!!errors.timezone} {...register('timezone')} />
        </FormField>
        <FormField label="Description" htmlFor="plant-desc" error={errors.description?.message} className="sm:col-span-2">
          <Textarea id="plant-desc" {...register('description')} />
        </FormField>
      </form>
    </Modal>
  );
}
