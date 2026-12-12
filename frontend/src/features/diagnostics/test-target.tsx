'use client';

import { useState } from 'react';
import {
  MODBUS_REGISTER_LABELS,
  MODBUS_REGISTER_TYPES,
  connectionTestTargetSchema,
  type ConnectionTestTarget,
  type DeviceProtocol,
  type ModbusRegisterType,
  type TagDto,
} from '@industrix/contracts';
import { FormError } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Select, type SelectOption } from '@/components/ui/select';
import { useTagOptions } from '../shared/options';

/**
 * "What to read" for a connection test: the platform default (the device's first mapped tag, else holding
 * register 0 / ServerStatus.State), one of the device's mapped tags, or a custom register / node.
 */
export interface TargetDraft {
  /** 'auto', 'custom' or `tag:<id>`. */
  choice: string;
  registerType: ModbusRegisterType;
  address: string;
  nodeId: string;
}

export const AUTO = 'auto';
export const CUSTOM = 'custom';
const TAG_PREFIX = 'tag:';

export const initialTargetDraft: TargetDraft = { choice: AUTO, registerType: 'holding', address: '0', nodeId: '' };

const [tagTargetSchema, registerTargetSchema, nodeTargetSchema] = connectionTestTargetSchema.options;

export interface TargetError {
  field: 'address' | 'nodeId' | 'choice';
  message: string;
}

export type BuiltTarget =
  | { success: true; target: ConnectionTestTarget | undefined; label: string }
  | { success: false; error: TargetError };

const autoLabel = (savedDevice: boolean, protocol: DeviceProtocol) =>
  savedDevice ? 'Automatic (first mapped tag)' : protocol === 'OPC_UA' ? 'Default (ServerStatus.State)' : 'Default (holding register 0)';

/** Validates the selection with the contract and describes it for the dialog until the run reports its own. */
export function buildTarget(protocol: DeviceProtocol, draft: TargetDraft, savedDevice: boolean, tags: readonly TagDto[]): BuiltTarget {
  if (draft.choice === AUTO) return { success: true, target: undefined, label: autoLabel(savedDevice, protocol) };
  if (draft.choice.startsWith(TAG_PREFIX)) {
    const tagId = draft.choice.slice(TAG_PREFIX.length);
    const parsed = tagTargetSchema.safeParse({ tagId });
    if (!parsed.success) return { success: false, error: { field: 'choice', message: parsed.error.issues[0]?.message ?? 'Select a tag' } };
    const tag = tags.find((t) => t.id === tagId);
    return { success: true, target: parsed.data, label: tag ? `Tag ${tag.key}` : 'Selected tag' };
  }
  if (protocol === 'OPC_UA') {
    if (draft.nodeId.trim() === '') return { success: false, error: { field: 'nodeId', message: 'Node ID is required' } };
    const parsed = nodeTargetSchema.safeParse({ nodeId: draft.nodeId });
    if (!parsed.success) return { success: false, error: { field: 'nodeId', message: parsed.error.issues[0]?.message ?? 'Invalid node ID' } };
    return { success: true, target: parsed.data, label: parsed.data.nodeId };
  }
  if (draft.address.trim() === '') return { success: false, error: { field: 'address', message: 'Address is required' } };
  const parsed = registerTargetSchema.safeParse({ registerType: draft.registerType, address: draft.address.trim() });
  if (!parsed.success) return { success: false, error: { field: 'address', message: parsed.error.issues[0]?.message ?? 'Invalid address' } };
  return { success: true, target: parsed.data, label: `${MODBUS_REGISTER_LABELS[parsed.data.registerType]} ${parsed.data.address}` };
}

/**
 * Selection state for one test launcher. `deviceId` is set for a saved device: its active mapped tags become
 * choices (loaded on demand) and "Automatic" means the server default for that device.
 */
export function useTestTarget(protocol: DeviceProtocol, deviceId: string | null, enabled = true) {
  const [draft, setDraft] = useState<TargetDraft>(initialTargetDraft);
  const [error, setError] = useState<TargetError | null>(null);
  const tagsQuery = useTagOptions({ deviceId: deviceId ?? undefined }, enabled && !!deviceId);
  const tags = deviceId ? tagsQuery.tags.filter((t) => t.source !== null) : [];
  const update = (patch: Partial<TargetDraft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setError(null);
  };
  /** Validated target, or null after showing the error next to the input. */
  const build = (): Extract<BuiltTarget, { success: true }> | null => {
    const r = buildTarget(protocol, draft, !!deviceId, tags);
    if (!r.success) {
      setError(r.error);
      return null;
    }
    setError(null);
    return r;
  };
  return { protocol, savedDevice: !!deviceId, draft, update, error, tags, tagsLoading: tagsQuery.isLoading && !!deviceId, build };
}

export type TestTargetState = ReturnType<typeof useTestTarget>;

const REGISTER_OPTIONS: SelectOption[] = MODBUS_REGISTER_TYPES.map((t) => ({ value: t, label: MODBUS_REGISTER_LABELS[t] }));

/** Compact "What to read" control: a select plus inline inputs for a custom register or node. */
export function TestTargetPicker({ state, idPrefix }: { state: TestTargetState; idPrefix: string }) {
  const { protocol, draft, update, error, tags, savedDevice } = state;
  const opcua = protocol === 'OPC_UA';
  const options: SelectOption[] = [
    { value: AUTO, label: autoLabel(savedDevice, protocol) },
    ...tags.map((t) => ({ value: `${TAG_PREFIX}${t.id}`, label: `Tag ${t.key} — ${t.name}` })),
    { value: CUSTOM, label: opcua ? 'Custom node' : 'Custom register' },
  ];
  const errorId = `${idPrefix}-target-error`;
  const invalid = (field: TargetError['field']) => error?.field === field;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <label htmlFor={`${idPrefix}-target`} className="text-sm font-medium text-text-muted">What to read</label>
        <Select
          id={`${idPrefix}-target`}
          className="min-w-0 max-w-full sm:max-w-72"
          options={options}
          value={draft.choice}
          aria-invalid={invalid('choice')}
          aria-describedby={invalid('choice') ? errorId : undefined}
          onChange={(e) => update({ choice: e.target.value })}
        />
        {draft.choice === CUSTOM && !opcua && (
          <>
            <Select
              aria-label="Register type"
              className="min-w-0"
              options={REGISTER_OPTIONS}
              value={draft.registerType}
              onChange={(e) => {
                const registerType = MODBUS_REGISTER_TYPES.find((t) => t === e.target.value);
                if (registerType) update({ registerType });
              }}
            />
            <Input
              aria-label="Address"
              type="number"
              inputMode="numeric"
              min={0}
              max={65_535}
              step={1}
              className="w-28"
              value={draft.address}
              aria-invalid={invalid('address')}
              aria-describedby={invalid('address') ? errorId : undefined}
              onChange={(e) => update({ address: e.target.value })}
            />
          </>
        )}
        {draft.choice === CUSTOM && opcua && (
          <Input
            aria-label="Node ID"
            placeholder="ns=2;s=Line1.Temperature"
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 font-mono sm:min-w-56"
            value={draft.nodeId}
            aria-invalid={invalid('nodeId')}
            aria-describedby={invalid('nodeId') ? errorId : undefined}
            onChange={(e) => update({ nodeId: e.target.value })}
          />
        )}
      </div>
      {error ? (
        <FormError id={errorId} message={error.message} />
      ) : (
        draft.choice === CUSTOM && !opcua && <p className="text-xs text-text-subtle">0-based protocol address (holding register 40001 is address 0).</p>
      )}
    </div>
  );
}
