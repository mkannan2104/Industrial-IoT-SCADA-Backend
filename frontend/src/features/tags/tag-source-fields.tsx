'use client';

import type { UseFormRegisterReturn } from 'react-hook-form';
import { tagSourceRequired, type DeviceProtocol } from '@industrix/contracts';
import { Badge } from '@/components/ui/status-badge';
import { Button } from '@/components/ui/button';
import { FormAlert, FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { PROTOCOL_LABELS } from '../shared/labels';
import { REGISTER_TYPE_OPTIONS, WORD_ORDER_OPTIONS, formatOptions, isModbus, visibleSourceFields, type SourceDraft, type SourceField } from './tag-source-draft';

interface FieldSpec {
  label: string;
  hint?: string;
  placeholder?: string;
  mono?: boolean;
  number?: { min?: number; max?: number; step: number | 'any' };
}

const SPECS: Record<SourceField, FieldSpec> = {
  registerType: { label: 'Register type' },
  address: {
    label: 'Address',
    hint: '0-based protocol address (0–65535). A "40001" style reference is holding register address 0.',
    number: { min: 0, max: 65_535, step: 1 },
  },
  format: { label: 'Value format' },
  wordOrder: { label: 'Word order', hint: 'Order of the two registers of a 32-bit value' },
  bit: { label: 'Bit', hint: 'Bit 0–15 of the register that holds the value', number: { min: 0, max: 15, step: 1 } },
  scale: { label: 'Scale', hint: 'Default 1; must not be 0', number: { step: 'any' } },
  offset: { label: 'Offset', hint: 'Default 0', number: { step: 'any' } },
  nodeId: { label: 'Node ID', placeholder: 'ns=2;s=Line1.Temperature', hint: 'Node ID of the variable on the OPC UA server', mono: true },
  field: { label: 'Payload field', placeholder: 'Tag key', hint: "Field in the device's payload; leave empty to use the tag key", mono: true },
};

const SELECT_OPTIONS: Partial<Record<SourceField, (draft: SourceDraft) => { value: string; label: string }[]>> = {
  registerType: () => REGISTER_TYPE_OPTIONS,
  format: (d) => formatOptions(d.registerType),
  wordOrder: () => WORD_ORDER_OPTIONS,
};

export type SourceErrors = Partial<Record<SourceField, { message?: string }>> | undefined;

/**
 * "Source" section of the tag form: where the device agent reads the value on the equipment. The inputs depend on the
 * device protocol and, for Modbus, on the register type and value format.
 */
export function TagSourceFields({ protocol, draft, mapped, hadSource, editing, register, errors, sectionError, onMap, onUnmap }: {
  /** Protocol of the selected device; null while no device is selected. */
  protocol: DeviceProtocol | null;
  draft: SourceDraft;
  /** False while an unmapped tag is not being mapped, or after "Remove mapping". */
  mapped: boolean;
  hadSource: boolean;
  editing: boolean;
  register: (field: SourceField) => UseFormRegisterReturn;
  errors: SourceErrors;
  sectionError?: string;
  onMap: () => void;
  onUnmap: () => void;
}) {
  const required = protocol ? tagSourceRequired(protocol) : false;
  const fields = protocol ? visibleSourceFields(protocol, draft) : [];
  const showFields = protocol !== null && (!required || mapped);

  let intro: string;
  if (!protocol) intro = 'Select a device to set where the value is read from.';
  else if (isModbus(protocol)) intro = `${PROTOCOL_LABELS[protocol]} register the device agent polls for this value.`;
  else if (protocol === 'OPC_UA') intro = 'OPC UA variable the device agent reads for this value.';
  else intro = 'The device publishes its values itself; map a field only when it differs from the tag key.';

  return (
    <section aria-labelledby="tag-src-title" className="flex flex-col gap-3 rounded-md border border-border bg-surface-muted p-4 sm:col-span-2">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3 id="tag-src-title" className="flex flex-wrap items-center gap-2 text-base font-medium text-text">
            Source
            {required && !mapped && <Badge tone="warn">Not mapped</Badge>}
          </h3>
          <p className="mt-0.5 text-sm text-text-subtle">{intro}</p>
        </div>
        {editing && required && mapped && hadSource && (
          <Button size="sm" variant="ghost" onClick={onUnmap}>Remove mapping</Button>
        )}
      </div>
      {required && !mapped && (
        <div className="flex flex-col items-start gap-2 rounded-md border border-warn/40 bg-warn-soft px-3 py-2.5 text-sm text-text">
          <p>
            {hadSource
              ? 'The mapping is removed when you save; the device agent then stops polling this tag.'
              : 'The device agent cannot poll this tag until its source is set.'}
          </p>
          <Button size="sm" onClick={onMap}>{hadSource ? 'Keep mapping' : 'Map source'}</Button>
        </div>
      )}
      <FormAlert message={sectionError} />
      {showFields && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {fields.map((f) => {
            const spec = SPECS[f];
            const id = `tag-src-${f}`;
            const error = errors?.[f]?.message;
            const common = { id, 'aria-invalid': !!error, 'aria-describedby': error ? `${id}-error` : undefined, ...register(f) };
            const options = SELECT_OPTIONS[f]?.(draft);
            const wide = f === 'nodeId' || f === 'field';
            return (
              <FormField
                key={f}
                label={spec.label}
                htmlFor={id}
                error={error}
                hint={spec.hint}
                required={required && (f === 'address' || f === 'nodeId')}
                className={wide ? 'sm:col-span-2' : undefined}
              >
                {options ? (
                  <Select options={options} {...common} />
                ) : spec.number ? (
                  <Input type="number" inputMode="decimal" min={spec.number.min} max={spec.number.max} step={spec.number.step} {...common} />
                ) : (
                  <Input placeholder={spec.placeholder} autoComplete="off" spellCheck={false} className={spec.mono ? 'font-mono' : undefined} {...common} />
                )}
              </FormField>
            );
          })}
          {fields.includes('scale') && (
            <p className="text-sm text-text-subtle sm:col-span-2">
              Engineering value: <span className="font-mono text-text">value = raw × scale + offset</span>
            </p>
          )}
        </div>
      )}
    </section>
  );
}
