'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import type { z } from 'zod';
import { createDeviceSchema, updateDeviceSchema, type DeviceDto } from '@industrix/contracts';
import { Button } from '@/components/ui/button';
import { FormAlert, FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { applyApiError, useFormAlert } from '@/hooks/use-api-form';
import { api } from '@/lib/api';
import { qk } from '@/lib/query-keys';
import { dropBlanks, numberInput } from '../shared/form-values';
import { KeyValueEditor, toRecord, toRows, validateRows, type KeyValueRow } from '../shared/key-value-editor';
import { DEVICE_TYPE_LABELS, PROTOCOL_LABELS, optionsOf } from '../shared/labels';
import { useGatewayOptions, usePlantOptions } from '../shared/options';
import { useMutationToast } from '../shared/use-mutation-toast';

type Values = z.input<typeof createDeviceSchema>;
type Output = z.output<typeof createDeviceSchema>;
const FIELDS = ['gatewayId', 'code', 'name', 'description', 'type', 'protocol', 'manufacturer', 'model', 'serialNumber', 'protocolConfig', 'offlineTimeoutSeconds'] as const;

const PROTOCOL_HINTS: Record<string, string> = {
  MODBUS_TCP: 'e.g. host, port, unitId',
  MODBUS_RTU: 'e.g. serialPort, baudRate, parity, unitId',
  OPC_UA: 'e.g. endpointUrl, namespace, securityPolicy',
  MQTT: 'e.g. sourceTopic',
};

export function DeviceFormModal({ open, onOpenChange, device, defaultGatewayId }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  device?: DeviceDto;
  defaultGatewayId?: string;
}) {
  const editing = !!device;
  const [plantId, setPlantId] = useState('');
  const plants = usePlantOptions(true, open && !editing);
  const gateways = useGatewayOptions(plantId || undefined, open && !editing);
  const [alert, setAlert] = useFormAlert();
  const [config, setConfig] = useState<KeyValueRow[]>(() => toRows(device?.protocolConfig));
  const form = useForm<Values, unknown, Output>({
    resolver: zodResolver(createDeviceSchema),
    values: {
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
      protocolConfig: {},
    },
  });
  const protocol = useWatch({ control: form.control, name: 'protocol' });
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
  const { register, formState: { errors, isSubmitting } } = form;

  const onOpen = (o: boolean) => {
    if (o) setConfig(toRows(device?.protocolConfig));
    setAlert(null);
    onOpenChange(o);
  };

  const submit = form.handleSubmit(async (v) => {
    setAlert(null);
    const configError = validateRows(config);
    if (configError) {
      setAlert(`Protocol settings: ${configError}`);
      return;
    }
    try {
      await m.mutateAsync({ ...v, protocolConfig: toRecord(config, true) });
      onOpenChange(false);
      form.reset();
    } catch (err) {
      setAlert(applyApiError(err, form.setError, FIELDS));
    }
  });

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
          <span className="text-sm font-medium text-text-muted">Protocol settings</span>
          <p className="text-sm text-text-subtle">Addressing the gateway uses to read this device ({PROTOCOL_HINTS[protocol ?? ''] ?? 'key/value pairs'}). Numbers and true/false are stored typed.</p>
          <KeyValueEditor label="Protocol settings" rows={config} onChange={setConfig} addLabel="Add setting" />
        </div>
      </form>
    </Modal>
  );
}
