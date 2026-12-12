'use client';

import { toNestErrors } from '@hookform/resolvers';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useForm, useWatch, type FieldError, type Resolver } from 'react-hook-form';
import type { z } from 'zod';
import { createTagSchema, staleAfterMs, updateTagSchema, type DeviceDto, type DeviceProtocol, type TagDataType, type TagDto, type TagSource } from '@industrix/contracts';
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
import { defaultFormat, defaultSourceDraft, resolveSource, sourceIssueTarget, toSourceDraft, type SourceDraft, type SourceField } from './tag-source-draft';
import { TagSourceFields, type SourceErrors } from './tag-source-fields';

/** Form values: the tag fields plus the source draft and whether the source section is switched on. */
type Values = Omit<z.input<typeof createTagSchema>, 'source'> & { source: SourceDraft; mapSource: boolean };
/** `source`: undefined = leave out, null = clear the stored mapping, object = validated source. */
type Output = Omit<z.output<typeof createTagSchema>, 'source'> & { source: TagSource | null | undefined };
interface TagFormContext {
  /** Protocol of the selected device; null while unknown (no device selected yet). */
  protocol: DeviceProtocol | null;
  /** The tag being edited has a stored source. */
  hadSource: boolean;
}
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

/**
 * Validates the tag with the shared contract and its source with `parseTagSource` for the device protocol and
 * data type, so per-field messages match the server's and every message shows at once.
 */
const tagResolver: Resolver<Values, TagFormContext, Output> = async (values, context, options) => {
  const { source: draft, mapSource, ...base } = values;
  const parsed = createTagSchema.safeParse(base);
  const errors: Record<string, FieldError> = {};
  if (!parsed.success) {
    for (const issue of parsed.error.issues) errors[issue.path.join('.')] ??= { type: issue.code, message: issue.message };
  }
  const protocol = context?.protocol ?? null;
  let source: TagSource | null | undefined;
  if (protocol) {
    const dataType: TagDataType = base.dataType ?? 'FLOAT';
    const result = resolveSource(protocol, dataType, draft, mapSource, context?.hadSource ?? false);
    if (result.success) source = result.source;
    else for (const issue of result.issues) errors[sourceIssueTarget(protocol, draft, issue.path)] ??= { type: 'validate', message: issue.message };
  }
  if (parsed.success && Object.keys(errors).length === 0) return { values: { ...parsed.data, source }, errors: {} };
  return { values: {}, errors: toNestErrors(errors, options) };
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
  const hadSource = !!tag?.source;
  // Set once the user changes a source input: from then on a data-type change keeps the draft instead of
  // replacing it with that type's defaults.
  const [sourceTouched, setSourceTouched] = useState(false);
  // Device chosen in the form (create only); its protocol decides the source fields.
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const selectedDeviceId = editing ? tag.device.id : (deviceId ?? defaultDeviceId ?? '');
  // The selected device is fetched by id, so its protocol is known even when it is not among the listed options.
  const selectedDevice = useQuery({
    queryKey: qk.devices.detail(selectedDeviceId),
    queryFn: ({ signal }) => api.get<DeviceDto>(`/devices/${selectedDeviceId}`, undefined, signal),
    enabled: open && !editing && selectedDeviceId !== '',
  });
  const protocol: DeviceProtocol | null = editing ? tag.device.protocol : (selectedDevice.data?.protocol ?? null);
  const values = useMemo<Values>(() => ({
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
      source: toSourceDraft(tag?.dataType ?? 'FLOAT', tag?.source ?? null),
      // New tags are always mapped when the protocol needs it; an unmapped tag is mapped on request.
      mapSource: tag ? hadSource : true,
    }), [tag, defaultDeviceId, hadSource]);
  const form = useForm<Values, TagFormContext, Output>({ resolver: tagResolver, values, context: { protocol, hadSource } });
  const dataType = useWatch({ control: form.control, name: 'dataType' });
  const draft = useWatch({ control: form.control, name: 'source' });
  const mapSource = useWatch({ control: form.control, name: 'mapSource' });
  const polling = useWatch({ control: form.control, name: 'pollingIntervalMs' });
  const isBoolean = dataType === 'BOOLEAN';

  // Limits and unit do not apply to boolean tags: clear them when the type switches.
  useEffect(() => {
    if (!isBoolean) return;
    for (const k of [...LIMITS, 'decimals', 'unit'] as const) form.setValue(k, k === 'unit' ? '' : undefined);
  }, [isBoolean, form]);

  // A new mapping starts from the data type's defaults (boolean → coil) until the user edits it; after that the
  // draft is kept. Either way, once submitted, the form re-validates against the new device or data type.
  useEffect(() => {
    if (!editing && !sourceTouched && dataType) {
      const defaults = defaultSourceDraft(dataType);
      const current = form.getValues('source');
      form.setValue('source', { ...defaults, nodeId: current.nodeId, field: current.field });
    }
    if (form.formState.isSubmitted) void form.trigger();
  }, [editing, sourceTouched, dataType, protocol, form]);

  const m = useMutationToast({
    mutationFn: async (v: Output) => {
      if (!editing) {
        const { source, ...rest } = v;
        return api.post<TagDto>('/tags', { ...dropBlanks(rest), ...(source ? { source } : {}) });
      }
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
        ...(v.source === undefined ? {} : { source: v.source }),
      }));
    },
    // The device configuration lists tag sources, so it changes with them.
    invalidate: [qk.tags.root, qk.devices.root, ['telemetry'], ['dashboard']],
    success: (t) => `Tag ${t.key} ${editing ? 'updated' : 'created'}`,
    toastErrors: false,
  });
  const { register, formState: { errors, isSubmitting } } = form;

  const onOpen = (o: boolean) => {
    setAlert(null);
    if (!o) {
      form.clearErrors();
      setSourceTouched(false);
      setDeviceId(null);
    }
    onOpenChange(o);
  };

  const submit = form.handleSubmit(async (v) => {
    setAlert(null);
    try {
      await m.mutateAsync(v);
      onOpenChange(false);
      form.reset();
      setSourceTouched(false);
      setDeviceId(null);
    } catch (err) {
      const current = form.getValues('source');
      setAlert(applyApiError(err, form.setError, FIELDS, (path) => {
        if (path !== 'source' && !path.startsWith('source.')) return null;
        return sourceIssueTarget(protocol, current, path.slice('source.'.length));
      }));
    }
  });

  const registerSource = (field: SourceField) =>
    register(`source.${field}`, {
      onChange: (e: { target: { value: string } }) => {
        setSourceTouched(true);
        // Coils and discrete inputs hold one bit; registers default to the data type's format.
        if (field === 'registerType') {
          form.setValue('source.format', defaultFormat(e.target.value, dataType ?? 'FLOAT'));
          form.setValue('source.bit', '');
        }
      },
    });
  const sourceErrors = errors.source as SourceErrors;
  const sectionError = (errors.root as Record<string, { message?: string }> | undefined)?.source?.message;

  const pollingMs = typeof polling === 'number' && Number.isFinite(polling) ? polling : null;

  return (
    <Modal
      open={open}
      onOpenChange={onOpen}
      size="lg"
      title={editing ? `Edit tag ${tag.key}` : 'Create tag'}
      description={editing ? 'Key, device and data type are fixed once readings exist.' : 'The key must match the name the device publishes in its telemetry payload.'}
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
              <Select id="tag-device" placeholder={devices.isLoading ? 'Loading…' : 'Select a device'} options={devices.options} aria-invalid={!!errors.deviceId} {...register('deviceId', { onChange: (e: { target: { value: string } }) => setDeviceId(e.target.value) })} />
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
        <TagSourceFields
          protocol={protocol}
          draft={draft ?? defaultSourceDraft(dataType ?? 'FLOAT')}
          mapped={mapSource ?? true}
          hadSource={hadSource}
          editing={editing}
          register={registerSource}
          errors={sourceErrors}
          sectionError={sectionError}
          onMap={() => form.setValue('mapSource', true)}
          onUnmap={() => {
            form.setValue('mapSource', false);
            form.clearErrors('source');
          }}
        />
        <FormField label="Description" htmlFor="tag-desc" error={errors.description?.message} className="sm:col-span-2">
          <Textarea id="tag-desc" {...register('description')} />
        </FormField>
      </form>
    </Modal>
  );
}
