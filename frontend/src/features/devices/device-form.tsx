'use client';

import { toNestErrors } from '@hookform/resolvers';
import { useMemo, useState } from 'react';
import { useForm, useWatch, type FieldError, type Resolver, type UseFormRegister } from 'react-hook-form';
import { PlugZap } from 'lucide-react';
import type { z } from 'zod';
import { createDeviceSchema, updateDeviceSchema, type DeviceDto, type DeviceProtocol, type ProtocolConfig } from '@industrix/contracts';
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
import { DEVICE_TYPE_LABELS, PROTOCOL_LABELS, optionsOf } from '../shared/labels';
import { useGatewayOptions, usePlantOptions } from '../shared/options';
import { useMutationToast } from '../shared/use-mutation-toast';
import { PROTOCOL_FIELDS, PROTOCOL_HELP, initialDrafts, parseDraft, visibleFields, type ProtocolDraft, type ProtocolDrafts, type ProtocolFieldSpec } from './protocol-fields';

/** Form values: the device fields plus one settings draft per protocol, so switching protocol keeps each draft. */
type Values = Omit<z.input<typeof createDeviceSchema>, 'protocolConfig'> & { settings: ProtocolDrafts };
type Output = z.output<typeof createDeviceSchema>;
const FIELDS = ['gatewayId', 'code', 'name', 'description', 'type', 'protocol', 'manufacturer', 'model', 'serialNumber', 'offlineTimeoutSeconds'] as const;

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

export function DeviceFormModal({ open, onOpenChange, device, defaultGatewayId }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  device?: DeviceDto;
  defaultGatewayId?: string;
}) {
  const editing = !!device;
  const canTest = useCan('devices:manage');
  const [plantId, setPlantId] = useState('');
  const plants = usePlantOptions(true, open && !editing);
  const gateways = useGatewayOptions(plantId || undefined, open && !editing);
  const [alert, setAlert] = useFormAlert();
  const [testOpen, setTestOpen] = useState(false);
  const [testTargetLabel, setTestTargetLabel] = useState<string | undefined>(undefined);
  const runner = useConnectionTestRunner();
  const values = useMemo<Values>(
    () => ({
      gatewayId: device?.gateway.id ?? defaultGatewayId ?? '',
      code: device?.code ?? '',
      name: device?.name ?? '',
      description: device?.description ?? '',
      type: device?.type ?? 'SENSOR',
      protocol: device?.protocol ?? 'MODBUS_TCP',
      manufacturer: device?.manufacturer ?? '',
      model: device?.model ?? '',
      serialNumber: device?.serialNumber ?? '',
      offlineTimeoutSeconds: device?.offlineTimeoutSeconds ?? undefined,
      settings: initialDrafts(device),
    }),
    [device, defaultGatewayId],
  );
  const form = useForm<Values, unknown, Output>({ resolver: deviceResolver, values });
  const protocol = (useWatch({ control: form.control, name: 'protocol' }) ?? 'MODBUS_TCP') as DeviceProtocol;
  const gatewayId = useWatch({ control: form.control, name: 'gatewayId' });
  const draft = (useWatch({ control: form.control, name: `settings.${protocol}` }) ?? {}) as ProtocolDraft;
  // Unsaved settings: the test reads the protocol default or a custom register/node (tags belong to a saved device).
  const testTarget = useTestTarget(protocol, null);
  const m = useMutationToast({
    mutationFn: async (v: Output) => {
      if (!editing) return api.post<DeviceDto>('/devices', dropBlanks(v));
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
      }));
    },
    invalidate: [qk.devices.root, qk.gateways.root, qk.plants.root, ['dashboard']],
    success: (d) => `Device ${d.name} ${editing ? 'updated' : 'created'}`,
    toastErrors: false,
  });
  const { register, setValue, getValues, formState: { errors, isSubmitting, isSubmitted } } = form;

  const onOpen = (o: boolean) => {
    setAlert(null);
    if (!o) form.reset();
    onOpenChange(o);
  };

  /** Keeps the OPC UA policy consistent with the mode: None goes with None, signing needs a real policy. */
  const onSecurityModeChange = (mode: string) => {
    const policyPath = settingsPath('OPC_UA', 'securityPolicy');
    const policy = getValues(policyPath);
    if (mode === 'None' && policy !== 'None') setValue(policyPath, 'None', { shouldValidate: isSubmitted });
    if (mode !== 'None' && policy === 'None') setValue(policyPath, 'Basic256Sha256', { shouldValidate: isSubmitted });
  };

  const submit = form.handleSubmit(async (v) => {
    setAlert(null);
    try {
      await m.mutateAsync(v);
      onOpenChange(false);
      form.reset();
    } catch (err) {
      setAlert(applyApiError(err, form.setError, FIELDS, (path) => {
        if (!path.startsWith('protocolConfig.')) return null;
        const field = path.slice('protocolConfig.'.length).split('.')[0] ?? '';
        return PROTOCOL_FIELDS[v.protocol].some((f) => f.name === field) ? settingsPath(v.protocol, field) : null;
      }));
    }
  });

  // Test the settings as they are in the form, before saving.
  const testGatewayId = editing ? device.gateway.id : gatewayId;
  const localConfig = parseDraft(protocol, draft);
  const testable = protocol !== 'MQTT';
  const testReady = !!testGatewayId && localConfig.success;
  const gatewayLabel = editing ? device.gateway.code : (gateways.options.find((o) => o.value === gatewayId)?.label.split(' — ')[0] ?? '—');
  const testConfig: ProtocolConfig = localConfig.success ? localConfig.data : {};
  const startTest = () => {
    if (!testGatewayId || !localConfig.success) return;
    const built = testTarget.build();
    if (!built) return;
    const request = { gatewayId: testGatewayId, protocol, protocolConfig: localConfig.data };
    runner.run(built.target ? { ...request, target: built.target } : request);
    setTestTargetLabel(built.label);
    setTestOpen(true);
  };

  const settingsErrors = errors.settings?.[protocol] as Partial<Record<string, { message?: string }>> | undefined;
  const rootConfigError = (errors.root as Record<string, { message?: string }> | undefined)?.protocolConfig?.message;

  return (
    <Modal
      open={open}
      onOpenChange={onOpen}
      size="lg"
      title={editing ? `Edit ${device.name}` : 'Add device'}
      description={editing ? 'Gateway and code are part of the telemetry topic and cannot be changed.' : 'Devices are reached by their gateway; the platform never connects to field equipment.'}
      footer={
        <>
          <Button onClick={() => onOpen(false)}>Cancel</Button>
          <Button variant="primary" type="submit" form="device-form" loading={isSubmitting}>{editing ? 'Save changes' : 'Add device'}</Button>
        </>
      }
    >
      <form id="device-form" onSubmit={submit} noValidate className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><FormAlert message={alert} /></div>
        {editing ? (
          <FormField label="Gateway" htmlFor="dev-gw" className="sm:col-span-2">
            <Input id="dev-gw" readOnly value={`${device.gateway.code} — ${device.gateway.name} (${device.plant.name})`} />
          </FormField>
        ) : (
          <>
            <FormField label="Plant" htmlFor="dev-plant" hint="Narrows the gateway list">
              <Select id="dev-plant" placeholder="All plants" options={plants.options} value={plantId} onChange={(e) => setPlantId(e.target.value)} />
            </FormField>
            <FormField label="Gateway" htmlFor="dev-gw" error={errors.gatewayId?.message} required>
              <Select id="dev-gw" placeholder={gateways.isLoading ? 'Loading…' : 'Select a gateway'} options={gateways.options} aria-invalid={!!errors.gatewayId} {...register('gatewayId')} />
            </FormField>
          </>
        )}
        <FormField label="Code" htmlFor="dev-code" error={errors.code?.message} required hint="Used in the telemetry topic, e.g. EM-01">
          <Input id="dev-code" readOnly={editing} aria-invalid={!!errors.code} {...register('code')} />
        </FormField>
        <FormField label="Name" htmlFor="dev-name" error={errors.name?.message} required>
          <Input id="dev-name" aria-invalid={!!errors.name} {...register('name')} />
        </FormField>
        <FormField label="Type" htmlFor="dev-type" error={errors.type?.message} required>
          <Select id="dev-type" options={optionsOf(DEVICE_TYPE_LABELS)} {...register('type')} />
        </FormField>
        <FormField label="Protocol" htmlFor="dev-protocol" error={errors.protocol?.message} required hint="Between gateway and device">
          <Select id="dev-protocol" options={optionsOf(PROTOCOL_LABELS)} {...register('protocol')} />
        </FormField>

        <section aria-labelledby="dev-pc-title" className="flex flex-col gap-3 rounded-md border border-border bg-surface-muted p-4 sm:col-span-2">
          <div className="min-w-0">
            <h3 id="dev-pc-title" className="text-base font-medium text-text">{PROTOCOL_LABELS[protocol]} settings</h3>
            <p className="mt-0.5 text-sm text-text-subtle">{PROTOCOL_HELP[protocol]}</p>
          </div>
          <FormAlert message={rootConfigError} />
          <ProtocolSettingsFields protocol={protocol} draft={draft} register={register} errors={settingsErrors} onSecurityModeChange={onSecurityModeChange} />
          {canTest && testable && (
            <div className="flex flex-col gap-2 border-t border-border pt-3 sm:flex-row sm:items-start sm:justify-between">
              <TestTargetPicker state={testTarget} idPrefix="dev-test" />
              <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
                <Button size="sm" icon={<PlugZap className="size-3.5" />} disabled={!testReady} onClick={startTest}>Test connection</Button>
                {!testReady && (
                  <span className="text-xs text-text-subtle">{testGatewayId ? 'Complete the settings to test' : 'Select a gateway to test'}</span>
                )}
              </div>
            </div>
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
      </form>
      {canTest && testable && (
        <ConnectionTestDialog
          open={testOpen}
          onOpenChange={setTestOpen}
          runner={runner}
          context={{ gateway: gatewayLabel, protocol, config: testConfig, device: null, target: testTargetLabel }}
        />
      )}
    </Modal>
  );
}
