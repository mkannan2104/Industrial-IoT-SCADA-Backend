import {
  MODBUS_REGISTER_LABELS,
  MODBUS_REGISTER_TYPES,
  MODBUS_VALUE_FORMATS,
  MODBUS_WORD_ORDERS,
  modbusRegisterCount,
  parseTagSource,
  tagSourceRequired,
  type DeviceProtocol,
  type ModbusValueFormat,
  type ModbusWordOrder,
  type TagDataType,
  type TagSource,
  type TagSourceIssue,
} from '@industrix/contracts';
import type { SelectOption } from '@/components/ui/select';

/**
 * Form-side tag source: one draft holding every protocol's fields as strings, exactly as the inputs hold them,
 * so switching the device (or data type) keeps what was typed. Validation and defaults come from the contract
 * (`parseTagSource`); this module only decides which inputs are visible and what is sent.
 */
export const SOURCE_FIELDS = ['registerType', 'address', 'format', 'wordOrder', 'bit', 'scale', 'offset', 'nodeId', 'field'] as const;
export type SourceField = (typeof SOURCE_FIELDS)[number];
export type SourceDraft = Record<SourceField, string>;

const isSourceField = (v: string): v is SourceField => SOURCE_FIELDS.some((f) => f === v);

/** Serial (RS-485, RS-232), TCP and Ethernet devices are polled as Modbus registers. */
export const isModbus = (p: DeviceProtocol) => p === 'MODBUS_TCP' || p === 'MODBUS_RTU' || p === 'RS232' || p === 'ETHERNET';
const isBitRegister = (t: string) => t === 'coil' || t === 'discrete';
const isWide = (format: string) => MODBUS_VALUE_FORMATS.some((f) => f === format && modbusRegisterCount(f) === 2);

export const REGISTER_TYPE_OPTIONS: SelectOption[] = MODBUS_REGISTER_TYPES.map((t) => ({ value: t, label: MODBUS_REGISTER_LABELS[t] }));

const FORMAT_LABELS: Record<ModbusValueFormat, string> = {
  int16: 'int16 — signed 16-bit',
  uint16: 'uint16 — unsigned 16-bit',
  int32: 'int32 — signed 32-bit (2 registers)',
  uint32: 'uint32 — unsigned 32-bit (2 registers)',
  float32: 'float32 — IEEE 754 (2 registers)',
  bool: 'bool — single bit',
};

export const WORD_ORDER_LABELS: Record<ModbusWordOrder, string> = {
  big: 'High word first (AB CD)',
  little: 'Low word first (CD AB)',
};
export const WORD_ORDER_OPTIONS: SelectOption[] = MODBUS_WORD_ORDERS.map((o) => ({ value: o, label: WORD_ORDER_LABELS[o] }));

/** Coils and discrete inputs hold a single bit; registers can hold any format. */
export function formatOptions(registerType: string): SelectOption[] {
  const formats = isBitRegister(registerType) ? (['bool'] as const) : MODBUS_VALUE_FORMATS;
  return formats.map((f) => ({ value: f, label: FORMAT_LABELS[f] }));
}

/** Contract default format for a register type, matched to the tag's data type. */
export function defaultFormat(registerType: string, dataType: TagDataType): ModbusValueFormat {
  if (isBitRegister(registerType) || dataType === 'BOOLEAN') return 'bool';
  return 'uint16';
}

/** Starting point for a new mapping: boolean tags usually come from a coil, numbers from a holding register. */
export function defaultSourceDraft(dataType: TagDataType): SourceDraft {
  const registerType = dataType === 'BOOLEAN' ? 'coil' : 'holding';
  return { registerType, address: '', format: defaultFormat(registerType, dataType), wordOrder: 'big', bit: '', scale: '1', offset: '0', nodeId: '', field: '' };
}

/** Draft for a stored (normalized) source; fields the source does not set keep the defaults. */
export function toSourceDraft(dataType: TagDataType, source: TagSource | null): SourceDraft {
  const draft = defaultSourceDraft(dataType);
  if (!source) return draft;
  for (const [k, v] of Object.entries(source)) {
    if (isSourceField(k)) draft[k] = String(v);
  }
  return draft;
}

/** Inputs shown for the protocol and the current draft. Hidden fields are not sent. */
export function visibleSourceFields(protocol: DeviceProtocol, draft: SourceDraft): SourceField[] {
  if (protocol === 'OPC_UA') return ['nodeId'];
  if (!tagSourceRequired(protocol)) return ['field'];
  const fields: SourceField[] = ['registerType', 'address', 'format'];
  if (isWide(draft.format)) fields.push('wordOrder');
  if (draft.format === 'bool' && !isBitRegister(draft.registerType)) fields.push('bit');
  if (draft.format !== 'bool') fields.push('scale', 'offset');
  return fields;
}

/** Visible fields → raw settings for the contract parser; blank optional numbers are left out so defaults apply. */
export function sourceDraftToRaw(protocol: DeviceProtocol, draft: SourceDraft): Record<string, string> {
  const raw: Record<string, string> = {};
  for (const f of visibleSourceFields(protocol, draft)) {
    const v = draft[f].trim();
    if (v === '' && f !== 'address' && f !== 'nodeId') continue;
    raw[f] = v;
  }
  return raw;
}

export type SourceResult =
  | { success: true; source: TagSource | null | undefined }
  | { success: false; issues: TagSourceIssue[] };

/**
 * What to send for the source:
 *  - `undefined`: leave it out (create without mapping on MQTT, or an edit that does not touch the mapping)
 *  - `null`: clear the stored mapping
 *  - an object: the validated source with defaults applied
 * `mapped` is false while the source section is switched off (unmapped tag not being mapped, or mapping removed).
 */
export function resolveSource(
  protocol: DeviceProtocol,
  dataType: TagDataType,
  draft: SourceDraft,
  mapped: boolean,
  hadSource: boolean,
): SourceResult {
  if (!tagSourceRequired(protocol) && draft.field.trim() === '') return { success: true, source: hadSource ? null : undefined };
  if (tagSourceRequired(protocol) && !mapped) return { success: true, source: hadSource ? null : undefined };
  const parsed = parseTagSource(protocol, dataType, sourceDraftToRaw(protocol, draft));
  return parsed.success ? { success: true, source: parsed.data } : { success: false, issues: parsed.issues };
}

/**
 * Form path for a source issue (client or server, path relative to `source`): the input when it is visible,
 * otherwise the section as a whole.
 */
export function sourceIssueTarget(protocol: DeviceProtocol | null, draft: SourceDraft, path: string): `source.${SourceField}` | 'root.source' {
  const field = path.split('.')[0] ?? '';
  if (protocol && isSourceField(field) && visibleSourceFields(protocol, draft).includes(field)) return `source.${field}`;
  return 'root.source';
}
