'use client';

import { toNestErrors } from '@hookform/resolvers';
import { useMemo, useState } from 'react';
import { useForm, useWatch, type FieldError, type Resolver, type UseFormRegister } from 'react-hook-form';
import { PlugZap } from 'lucide-react';
import type { z } from 'zod';
import { createDeviceSchema, updateDeviceSchema, type DataCollectionMode, type DeviceDto, type DeviceProtocol, type DeviceSaveResult, type DeviceType, type StartConnectionTestInput } from '@industrix/contracts';
import { Button } from '@/components/ui/button';
import { FormAlert, FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { applyApiError, useFormAlert } from '@/hooks/use-api-form';
import { useCan } from '@/hooks/use-session';
import { api } from '@/lib/api';
import { qk } from '@/lib/query-keys';
import { ConnectionTestDialog } from '../diagnostics/connection-test-dialog';
import { TestTargetPicker, useTestTarget } from '../diagnostics/test-target';
import { useConnectionTestRunner } from '../diagnostics/use-connection-test';
import { dropBlanks, numberInput } from '../shared/form-values';
import { KeyValueEditor, toRecord, toRows, validateRows, type KeyValueRow } from '../shared/key-value-editor';
import { DEVICE_TYPE_LABELS, PROTOCOL_LABELS, optionsOf } from '../shared/labels';
import { usePlantOptions } from '../shared/options';
import { useMutationToast } from '../shared/use-mutation-toast';
import { CollectionChoice, CollectionControl } from './collection';
import { PROTOCOL_FIELDS, PROTOCOL_HELP, initialDrafts, parseDraft, protocolOptionsFor, protocolsForType, visibleFields, type ProtocolDraft, type ProtocolDrafts, type ProtocolFieldSpec } from './protocol-fields';

/** Form values: the device fields plus one settings draft per protocol, so switching protocol keeps each draft. */
type Values = Omit<z.input<typeof createDeviceSchema>, 'protocolConfig'> & { settings: ProtocolDrafts };
type Output = z.output<typeof createDeviceSchema>;
const FIELDS = ['plantId', 'code', 'name', 'description', 'type', 'protocol', 'manufacturer', 'model', 'serialNumber', 'offlineTimeoutSeconds'] as const;

const settingsPath = (protocol: DeviceProtocol, field: string) => `settings.${protocol}.${field}` as const;

/**
 * Validates the device with the shared contract. Protocol settings of the selected protocol are validated with
 * the contract's protocol parser even when other fields are invalid, so every message shows at once.
 */
const deviceResolver: Resolver<Values, unknown, Output> = async (values, _context, options) => {
  const { settings, ...base } = values;
  const protocol = (base.protocol ?? 'MODBUS_TCP') as DeviceProtocol;
  const config = parseDraft(protocol, settings?.[protocol]);
  const parsed = createDeviceSchema.safeParse({ ...base, protocolConfig: config.success ? config.data : {} });
  const errors: Record<string, FieldError> = {};
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      if (issue.path[0] === 'protocolConfig') continue;
      errors[issue.path.join('.')] ??= { type: issue.code, message: issue.message };
    }
  }
  if (!config.success) {
    for (const issue of config.issues) {
      const key = issue.path ? settingsPath(protocol, issue.path.split('.')[0]!) : 'root.protocolConfig';
      errors[key] ??= { type: 'validate', message: issue.message };
    }
  }
  if (parsed.success && config.success && Object.keys(errors).length === 0) {
    return { values: { ...parsed.data, protocolConfig: config.data }, errors: {} };
  }
  return { values: {}, errors: toNestErrors(errors, options) };
};

/** Protocol and settings of the unsaved-settings test being shown, so the dialog describes what was actually sent. */
function unsavedSettings(request: StartConnectionTestInput | null, fallback: DeviceProtocol) {
  return request && 'protocolConfig' in request ? { protocol: request.protocol, config: request.protocolConfig } : { protocol: fallback, config: {} };
}

function ProtocolSettingsFields({ protocol, draft, register, errors, onSecurityModeChange }: {
  protocol: DeviceProtocol;
  draft: ProtocolDraft;
  register: UseFormRegister<Values>;
  errors: Partial<Record<string, { message?: string }>> | undefined;
  onSecurityModeChange: (mode: string) => void;
}) {
  const fields = visibleFields(protocol, draft);
  if (fields.length === 0) return null;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {fields.map((f: ProtocolFieldSpec) => {
        const id = `dev-pc-${protocol}-${f.name}`;
        const error = errors?.[f.name]?.message;
        const reg = register(settingsPath(protocol, f.name), f.name === 'securityMode' ? { onChange: (e: { target: { value: string } }) => onSecurityModeChange(e.target.value) } : undefined);
        const common = { id, 'aria-invalid': !!error, 'aria-describedby': error ? `${id}-error` : undefined, ...reg };
        return (
          <FormField key={f.name} label={f.unit ? `${f.label} (${f.unit})` : f.label} htmlFor={id} error={error} hint={f.hint} required={f.kind === 'text'} className={f.wide ? 'sm:col-span-2' : undefined}>
            {f.kind === 'select' ? (
              <Select options={f.options ?? []} {...common} />
            ) : f.kind === 'number' ? (
              <Input type="number" inputMode="numeric" min={f.min} max={f.max} step={1} {...common} />
            ) : (
              <Input placeholder={f.placeholder} autoComplete="off" spellCheck={false} className="font-mono" {...common} />
            )}
          </FormField>
        );
      })}
    </div>
  );
}

export function DeviceFormModal({ open, onOpenChange, device, defaultPlantId, onCreated, onCollectionChanged }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  device?: DeviceDto;
  defaultPlantId?: string;
  /**
   * Receives the created device. Remote-agent devices come with one-time credentials (null for platform
   * collection); the caller must show and then drop them.
   */
  onCreated?: (result: DeviceSaveResult) => void;
  /** Receives the result of a data collection change made while editing (credentials when switched to Remote agent). */
  onCollectionChanged?: (result: DeviceSaveResult) => void;
}) {
  const editing = !!device;
  const canTest = useCan('devices:manage');
  const plants = usePlantOptions(true, open && !editing);
  const [alert, setAlert] = useFormAlert();
  const [testOpen, setTestOpen] = useState(false);
  const [testTargetLabel, setTestTargetLabel] = useState<string | undefined>(undefined);
  const runner = useConnectionTestRunner();
  const [meta, setMeta] = useState<KeyValueRow[]>(() => toRows(device?.metadata));
  // Start every opening from the stored metadata (adjusting state while rendering, as React recommends).
  const metaKey = open ? `${device?.id ?? 'new'}:${device?.updatedAt ?? ''}` : null;
  const [seenMetaKey, setSeenMetaKey] = useState(metaKey);
  if (seenMetaKey !== metaKey) {
    setSeenMetaKey(metaKey);
    if (metaKey !== null) setMeta(toRows(device?.metadata));
  }
  const values = useMemo<Values>(
    () => ({
      plantId: device?.plant.id ?? defaultPlantId ?? '',
      code: device?.code ?? '',
      name: device?.name ?? '',
      description: device?.description ?? '',
      type: device?.type ?? 'SENSOR',
      protocol: device?.protocol ?? 'MODBUS_TCP',
      manufacturer: device?.manufacturer ?? '',
      model: device?.model ?? '',
      serialNumber: device?.serialNumber ?? '',
      offlineTimeoutSeconds: device?.offlineTimeoutSeconds ?? undefined,
      collection: device?.collection ?? 'PLATFORM',
      settings: initialDrafts(device),
    }),
    [device, defaultPlantId],
  );
  const form = useForm<Values, unknown, Output>({ resolver: deviceResolver, values });
  const protocol = (useWatch({ control: form.control, name: 'protocol' }) ?? 'MODBUS_TCP') as DeviceProtocol;
  const type = (useWatch({ control: form.control, name: 'type' }) ?? 'SENSOR') as DeviceType;
  const draft = (useWatch({ control: form.control, name: `settings.${protocol}` }) ?? {}) as ProtocolDraft;
  const collection = (useWatch({ control: form.control, name: 'collection' }) ?? 'PLATFORM') as DataCollectionMode;
  // Editing: tests run against the saved device and its saved settings. Creating: the platform collector tests the
  // settings currently in the form.
  const testProtocol: DeviceProtocol = device?.protocol ?? protocol;
  const testTarget = useTestTarget(testProtocol, device?.id ?? null, editing && canTest && open);
  const m = useMutationToast<Output & { metadata: Record<string, string> }, DeviceSaveResult | DeviceDto>({
    mutationFn: async (v) => {
      if (!editing) return api.post<DeviceSaveResult>('/devices', dropBlanks(v));
      const blank = (s: string | undefined) => (s && s.trim() ? s : null);
      return api.patch<DeviceDto>(`/devices/${device.id}`, updateDeviceSchema.parse({
        name: v.name,
        description: blank(v.description),
        type: v.type,
        protocol: v.protocol,
        manufacturer: blank(v.manufacturer),
        model: blank(v.model),
        serialNumber: blank(v.serialNumber),
        protocolConfig: v.protocolConfig,
        offlineTimeoutSeconds: v.offlineTimeoutSeconds ?? null,
        metadata: v.metadata,
      }));
    },
    invalidate: [qk.devices.root, qk.plants.root, ['dashboard']],
    success: (r) => `Device ${'device' in r ? r.device.name : r.name} ${editing ? 'updated' : 'created'}`,
    toastErrors: false,
    // A created remote-agent device comes with its one-time MQTT password: keep it out of the mutation cache.
    secretResult: true,
  });
  const { register, setValue, getValues, formState: { errors, isSubmitting, isSubmitted, isDirty } } = form;

  const onOpen = (o: boolean) => {
    setAlert(null);
    if (!o) form.reset();
    onOpenChange(o);
  };

  /** Keeps the protocol valid for the type: when the current one is no longer offered, the first offered applies. */
  const onTypeChange = (next: string) => {
    const offered = protocolsForType(next as DeviceType);
    if (!offered.includes(getValues('protocol') as DeviceProtocol)) setValue('protocol', offered[0] ?? 'MODBUS_TCP', { shouldValidate: isSubmitted });
  };

  /** Keeps the OPC UA policy consistent with the mode: None goes with None, signing needs a real policy. */
  /** MQTT devices publish with their own credentials, so they always need a remote agent (credentials). */
  const onProtocolChange = (next: DeviceProtocol) => {
    setValue('protocol', next, { shouldDirty: true, shouldValidate: isSubmitted });
    if (!editing && next === 'MQTT') setValue('collection', 'REMOTE_AGENT', { shouldDirty: true });
  };

  const onSecurityModeChange = (mode: string) => {
    const policyPath = settingsPath('OPC_UA', 'securityPolicy');
    const policy = getValues(policyPath);
    if (mode === 'None' && policy !== 'None') setValue(policyPath, 'None', { shouldValidate: isSubmitted });
    if (mode !== 'None' && policy === 'None') setValue(policyPath, 'Basic256Sha256', { shouldValidate: isSubmitted });
  };

  const submit = form.handleSubmit(async (v) => {
    setAlert(null);
    const metaError = validateRows(meta);
    if (metaError) {
      setAlert(`Metadata: ${metaError}`);
      return;
    }
    try {
      const result = await m.mutateAsync({ ...v, metadata: toRecord(meta) });
      // The result holds the one-time secret for new devices: hand it over and clear it from the mutation state.
      m.reset();
      onOpenChange(false);
      form.reset();
      if (!editing && 'device' in result) onCreated?.(result);
    } catch (err) {
      setAlert(applyApiError(err, form.setError, FIELDS, (path) => {
        if (!path.startsWith('protocolConfig.')) return null;
        const field = path.slice('protocolConfig.'.length).split('.')[0] ?? '';
        return PROTOCOL_FIELDS[v.protocol].some((f) => f.name === field) ? settingsPath(v.protocol, field) : null;
      }));
    }
  });

  // Saved devices are tested in both modes; unsaved settings only by the platform collector.
  const testable = editing ? device.protocol !== 'MQTT' : collection === 'PLATFORM' && protocol !== 'MQTT';
  const startTest = () => {
    if (!device) return;
    const built = testTarget.build();
    if (!built) return;
    runner.run(built.target ? { deviceId: device.id, target: built.target } : { deviceId: device.id });
    setTestTargetLabel(built.label);
    setTestOpen(true);
  };

  /** Tests the settings currently in the form: validates the plant and the protocol fields first, next to the inputs. */
  const startUnsavedTest = () => {
    setAlert(null);
    form.clearErrors(['plantId', `settings.${protocol}`]);
    form.clearErrors('root.protocolConfig');
    let valid = true;
    const plantId = getValues('plantId');
    if (!plantId) {
      form.setError('plantId', { type: 'validate', message: 'Select a plant' });
      valid = false;
    }
    const config = parseDraft(protocol, getValues(`settings.${protocol}`));
    if (!config.success) {
      for (const issue of config.issues) {
        const field = issue.path?.split('.')[0];
        form.setError(field ? settingsPath(protocol, field) : 'root.protocolConfig', { type: 'validate', message: issue.message });
      }
      valid = false;
    }
    const built = testTarget.build();
    if (!built || !valid || !config.success) return;
    const request: StartConnectionTestInput = { plantId, protocol, protocolConfig: config.data, ...(built.target ? { target: built.target } : {}) };
    runner.run(request);
    setTestTargetLabel(built.label);
    setTestOpen(true);
  };

  const onCollectionChange = (result: DeviceSaveResult) => {
    if (!result.credentials) return;
    // The new credentials are shown by the caller: close the form so the one-time dialog is the only one open.
    onOpenChange(false);
    form.reset();
    onCollectionChanged?.(result);
  };

  const settingsErrors = errors.settings?.[protocol] as Partial<Record<string, { message?: string }>> | undefined;
  const rootConfigError = (errors.root as Record<string, { message?: string }> | undefined)?.protocolConfig?.message;

  return (
    <Modal
      open={open}
      onOpenChange={onOpen}
      size="lg"
      title={editing ? `Edit ${device.name}` : 'Add device'}
      description={editing ? 'Plant and code are part of the device’s identity and cannot be changed.' : 'The platform collector reads the equipment directly; a remote agent is only needed for equipment the server cannot reach.'}
      footer={
        <>
          <Button onClick={() => onOpen(false)}>Cancel</Button>
          <Button variant="primary" type="submit" form="device-form" loading={isSubmitting}>{editing ? 'Save changes' : 'Add device'}</Button>
        </>
      }
    >
      <form id="device-form" onSubmit={submit} noValidate className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><FormAlert message={alert} /></div>
        <FormField label="Plant" htmlFor="dev-plant" error={errors.plantId?.message} required>
          {editing ? (
            <Input id="dev-plant" readOnly value={`${device.plant.name} (${device.plant.code})`} />
          ) : (
            <Select id="dev-plant" placeholder={plants.isLoading ? 'Loading…' : 'Select a plant'} options={plants.options} aria-invalid={!!errors.plantId} {...register('plantId')} />
          )}
        </FormField>
        <FormField label="Code" htmlFor="dev-code" error={errors.code?.message} required hint="Part of the device's topics (and its MQTT user name with a remote agent), e.g. EM-01">
          <Input id="dev-code" readOnly={editing} aria-invalid={!!errors.code} {...register('code')} />
        </FormField>
        <FormField label="Name" htmlFor="dev-name" error={errors.name?.message} required>
          <Input id="dev-name" aria-invalid={!!errors.name} {...register('name')} />
        </FormField>
        <FormField label="Type" htmlFor="dev-type" error={errors.type?.message} required>
          <Select id="dev-type" options={optionsOf(DEVICE_TYPE_LABELS)} {...register('type', { onChange: (e: { target: { value: string } }) => onTypeChange(e.target.value) })} />
        </FormField>
        <FormField label="Communication protocol" htmlFor="dev-protocol" error={errors.protocol?.message} required hint="How the equipment is reached; depends on the type">
          <Select id="dev-protocol" name="protocol" options={protocolOptionsFor(type)} value={protocol} aria-invalid={!!errors.protocol} onChange={(e) => onProtocolChange(e.target.value as DeviceProtocol)} />
        </FormField>

        <div className="sm:col-span-2">
          {editing ? (
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium text-text-muted">Data collection</span>
              <CollectionControl
                device={device}
                canChange={canTest}
                onChanged={onCollectionChange}
                disabledReason={isDirty ? 'Save or discard your changes before changing data collection.' : undefined}
              />
            </div>
          ) : (
            <CollectionChoice
              value={collection}
              onChange={(mode) => setValue('collection', mode, { shouldDirty: true })}
              disabled={protocol === 'MQTT' ? ['PLATFORM'] : []}
              note={protocol === 'MQTT' ? 'MQTT devices publish to the broker themselves with their own credentials, so they use a remote agent.' : undefined}
            />
          )}
        </div>

        <section aria-labelledby="dev-pc-title" className="flex flex-col gap-3 rounded-md border border-border bg-surface-muted p-4 sm:col-span-2">
          <div className="min-w-0">
            <h3 id="dev-pc-title" className="text-base font-medium text-text">{PROTOCOL_LABELS[protocol]} settings</h3>
            <p className="mt-0.5 text-sm text-text-subtle">{PROTOCOL_HELP[protocol]}</p>
          </div>
          <FormAlert message={rootConfigError} />
          <ProtocolSettingsFields protocol={protocol} draft={draft} register={register} errors={settingsErrors} onSecurityModeChange={onSecurityModeChange} />
          {canTest && testable && (
            <div className="flex flex-col gap-2 border-t border-border pt-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex min-w-0 flex-col gap-2">
                <TestTargetPicker state={testTarget} idPrefix="dev-test" />
                <p className="text-xs text-text-subtle">
                  {editing
                    ? `Tests the saved device (${device.code}) with its saved settings. Save changes first to test them.`
                    : 'The platform collector tests these settings with read-only requests before the device is saved.'}
                </p>
              </div>
              <Button size="sm" className="shrink-0 self-start" icon={<PlugZap className="size-3.5" />} onClick={editing ? startTest : startUnsavedTest}>Test connection</Button>
            </div>
          )}
          {canTest && !editing && collection === 'REMOTE_AGENT' && protocol !== 'MQTT' && (
            <p className="border-t border-border pt-3 text-xs text-text-subtle">
              Remote-agent devices are tested through their agent: add the device, start the agent with the credentials shown, then run a test.
            </p>
          )}
        </section>

        <FormField label="Manufacturer" htmlFor="dev-mfr" error={errors.manufacturer?.message}>
          <Input id="dev-mfr" {...register('manufacturer')} />
        </FormField>
        <FormField label="Model" htmlFor="dev-model" error={errors.model?.message}>
          <Input id="dev-model" {...register('model')} />
        </FormField>
        <FormField label="Serial number" htmlFor="dev-serial" error={errors.serialNumber?.message}>
          <Input id="dev-serial" {...register('serialNumber')} />
        </FormField>
        <FormField label="Offline timeout (s)" htmlFor="dev-timeout" error={errors.offlineTimeoutSeconds?.message} hint="Blank uses the platform default">
          <Input id="dev-timeout" type="number" min={10} max={86400} {...register('offlineTimeoutSeconds', numberInput)} />
        </FormField>
        <FormField label="Description" htmlFor="dev-desc" error={errors.description?.message} className="sm:col-span-2">
          <Textarea id="dev-desc" {...register('description')} />
        </FormField>
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <span className="text-sm font-medium text-text-muted">Notes</span>
          <p className="text-sm text-text-subtle">Free-form labels such as location, panel, rack or firmware version.</p>
          <KeyValueEditor label="Notes" rows={meta} onChange={setMeta} addLabel="Add note" />
        </div>
      </form>
      {canTest && testable && (
        <ConnectionTestDialog
          open={testOpen}
          onOpenChange={setTestOpen}
          runner={runner}
          context={
            editing
              ? { protocol: device.protocol, config: device.protocolConfig, device: device.code, executedBy: device.collection === 'PLATFORM' ? 'COLLECTOR' : 'AGENT', target: testTargetLabel }
              : { ...unsavedSettings(runner.request, protocol), device: null, executedBy: 'COLLECTOR', target: testTargetLabel }
          }
        />
      )}
    </Modal>
  );
}
