'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import type { z } from 'zod';
import { createTagSchema, staleAfterMs, updateTagSchema, type TagDto } from '@industrix/contracts';
import { Button } from '@/components/ui/button';
import { FormAlert, FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { applyApiError, useFormAlert } from '@/hooks/use-api-form';
import { api } from '@/lib/api';
import { formatDuration } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { dropBlanks, numberInput } from '../shared/form-values';
import { DATA_TYPE_LABELS, optionsOf } from '../shared/labels';
import { useDeviceOptions, usePlantOptions } from '../shared/options';
import { useMutationToast } from '../shared/use-mutation-toast';

type Values = z.input<typeof createTagSchema>;
type Output = z.output<typeof createTagSchema>;
const LIMITS = ['rangeMin', 'rangeMax', 'alarmLow', 'warnLow', 'warnHigh', 'alarmHigh'] as const;
const FIELDS = ['deviceId', 'key', 'name', 'description', 'dataType', 'unit', 'pollingIntervalMs', 'decimals', ...LIMITS] as const;

const LIMIT_LABELS: Record<(typeof LIMITS)[number], { label: string; hint?: string }> = {
  rangeMin: { label: 'Range min', hint: 'Engineering range' },
  rangeMax: { label: 'Range max' },
  alarmLow: { label: 'Alarm low (LL)' },
  warnLow: { label: 'Warning low (L)' },
  warnHigh: { label: 'Warning high (H)' },
  alarmHigh: { label: 'Alarm high (HH)' },
};

const toNull = <T,>(v: T | undefined): T | null => (v === undefined || (typeof v === 'string' && v.trim() === '') ? null : v);

export function TagFormModal({ open, onOpenChange, tag, defaultDeviceId }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  tag?: TagDto;
  defaultDeviceId?: string;
}) {
  const editing = !!tag;
  const [plantId, setPlantId] = useState('');
  const plants = usePlantOptions(true, open && !editing);
  const devices = useDeviceOptions({ plantId: plantId || undefined }, open && !editing);
  const [alert, setAlert] = useFormAlert();
  const form = useForm<Values, unknown, Output>({
    resolver: zodResolver(createTagSchema),
    values: {
      deviceId: tag?.device.id ?? defaultDeviceId ?? '',
      key: tag?.key ?? '',
      name: tag?.name ?? '',
      description: tag?.description ?? '',
      dataType: tag?.dataType ?? 'FLOAT',
      unit: tag?.unit ?? '',
      pollingIntervalMs: tag?.pollingIntervalMs ?? 1000,
      decimals: tag?.decimals ?? undefined,
      rangeMin: tag?.rangeMin ?? undefined,
      rangeMax: tag?.rangeMax ?? undefined,
      alarmLow: tag?.alarmLow ?? undefined,
      warnLow: tag?.warnLow ?? undefined,
      warnHigh: tag?.warnHigh ?? undefined,
      alarmHigh: tag?.alarmHigh ?? undefined,
    },
  });
  const dataType = useWatch({ control: form.control, name: 'dataType' });
  const polling = useWatch({ control: form.control, name: 'pollingIntervalMs' });
  const isBoolean = dataType === 'BOOLEAN';

  // Limits and unit do not apply to boolean tags: clear them when the type switches.
  useEffect(() => {
    if (!isBoolean) return;
    for (const k of [...LIMITS, 'decimals', 'unit'] as const) form.setValue(k, k === 'unit' ? '' : undefined);
  }, [isBoolean, form]);

  const m = useMutationToast({
    mutationFn: async (v: Output) => {
      if (!editing) return api.post<TagDto>('/tags', dropBlanks(v));
      return api.patch<TagDto>(`/tags/${tag.id}`, updateTagSchema.parse({
        name: v.name,
        description: toNull(v.description),
        unit: toNull(v.unit),
        pollingIntervalMs: v.pollingIntervalMs,
        decimals: toNull(v.decimals),
        rangeMin: toNull(v.rangeMin),
        rangeMax: toNull(v.rangeMax),
        alarmLow: toNull(v.alarmLow),
        warnLow: toNull(v.warnLow),
        warnHigh: toNull(v.warnHigh),
        alarmHigh: toNull(v.alarmHigh),
      }));
    },
    invalidate: [qk.tags.root, qk.devices.root, ['telemetry'], ['dashboard']],
    success: (t) => `Tag ${t.key} ${editing ? 'updated' : 'created'}`,
    toastErrors: false,
  });
  const { register, formState: { errors, isSubmitting } } = form;

  const onOpen = (o: boolean) => {
    setAlert(null);
    if (!o) form.clearErrors();
    onOpenChange(o);
  };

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

  const pollingMs = typeof polling === 'number' && Number.isFinite(polling) ? polling : null;

  return (
    <Modal
      open={open}
      onOpenChange={onOpen}
      size="lg"
      title={editing ? `Edit tag ${tag.key}` : 'Create tag'}
      description={editing ? 'Key, device and data type are fixed once readings exist.' : 'The key must match the name the gateway publishes in its telemetry payload.'}
      footer={
        <>
          <Button onClick={() => onOpen(false)}>Cancel</Button>
          <Button variant="primary" type="submit" form="tag-form" loading={isSubmitting}>{editing ? 'Save changes' : 'Create tag'}</Button>
        </>
      }
    >
      <form id="tag-form" onSubmit={submit} noValidate className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><FormAlert message={alert} /></div>
        {editing ? (
          <FormField label="Device" htmlFor="tag-device" className="sm:col-span-2">
            <Input id="tag-device" readOnly value={`${tag.device.code} — ${tag.device.name} (${tag.plant.name})`} />
          </FormField>
        ) : (
          <>
            <FormField label="Plant" htmlFor="tag-plant" hint="Narrows the device list">
              <Select id="tag-plant" placeholder="All plants" options={plants.options} value={plantId} onChange={(e) => setPlantId(e.target.value)} />
            </FormField>
            <FormField label="Device" htmlFor="tag-device" error={errors.deviceId?.message} required>
              <Select id="tag-device" placeholder={devices.isLoading ? 'Loading…' : 'Select a device'} options={devices.options} aria-invalid={!!errors.deviceId} {...register('deviceId')} />
            </FormField>
          </>
        )}
        <FormField label="Key" htmlFor="tag-key" error={errors.key?.message} required hint="e.g. voltage_l1">
          <Input id="tag-key" readOnly={editing} className="font-mono" aria-invalid={!!errors.key} {...register('key')} />
        </FormField>
        <FormField label="Name" htmlFor="tag-name" error={errors.name?.message} required>
          <Input id="tag-name" aria-invalid={!!errors.name} {...register('name')} />
        </FormField>
        <FormField label="Data type" htmlFor="tag-type" error={errors.dataType?.message} required>
          {editing ? (
            <Input id="tag-type" readOnly value={DATA_TYPE_LABELS[tag.dataType]} />
          ) : (
            <Select id="tag-type" options={optionsOf(DATA_TYPE_LABELS)} {...register('dataType')} />
          )}
        </FormField>
        <FormField
          label="Polling interval (ms)"
          htmlFor="tag-poll"
          error={errors.pollingIntervalMs?.message}
          required
          hint={pollingMs !== null && pollingMs >= 100 ? `Shown as stale after ${formatDuration(staleAfterMs(pollingMs) / 1000)} without data` : undefined}
        >
          <Input id="tag-poll" type="number" min={100} max={3600000} aria-invalid={!!errors.pollingIntervalMs} {...register('pollingIntervalMs', numberInput)} />
        </FormField>
        {!isBoolean && (
          <>
            <FormField label="Unit" htmlFor="tag-unit" error={errors.unit?.message} hint="e.g. V, kW, °C">
              <Input id="tag-unit" aria-invalid={!!errors.unit} {...register('unit')} />
            </FormField>
            <FormField label="Decimals" htmlFor="tag-decimals" error={errors.decimals?.message} hint="Display precision, 0–9">
              <Input id="tag-decimals" type="number" min={0} max={9} aria-invalid={!!errors.decimals} {...register('decimals', numberInput)} />
            </FormField>
            <fieldset className="grid grid-cols-1 gap-4 rounded-md border border-border p-3 sm:col-span-2 sm:grid-cols-2">
              <legend className="px-1 text-sm font-medium text-text-muted">Range and thresholds</legend>
              <p className="text-sm text-text-subtle sm:col-span-2">Readings outside the range are rejected. Thresholds must be ordered LL ≤ L &lt; H ≤ HH and lie within the range.</p>
              {LIMITS.map((k) => (
                <FormField key={k} label={LIMIT_LABELS[k].label} htmlFor={`tag-${k}`} error={errors[k]?.message}>
                  <Input id={`tag-${k}`} type="number" step="any" aria-invalid={!!errors[k]} {...register(k, numberInput)} />
                </FormField>
              ))}
            </fieldset>
          </>
        )}
        <FormField label="Description" htmlFor="tag-desc" error={errors.description?.message} className="sm:col-span-2">
          <Textarea id="tag-desc" {...register('description')} />
        </FormField>
      </form>
    </Modal>
  );
}
