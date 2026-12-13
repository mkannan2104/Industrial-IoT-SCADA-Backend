import { DATA_COLLECTION_LABELS, PROTOCOL_LABELS, type DataCollectionMode, type DeviceType, type TagDataType } from '@industrix/contracts';

export { DATA_COLLECTION_LABELS, PROTOCOL_LABELS };

/** One-line explanation of each data collection mode. */
export const DATA_COLLECTION_HELP: Record<DataCollectionMode, string> = {
  PLATFORM: 'The platform connects to the device itself - no software or credentials needed',
  REMOTE_AGENT: 'For equipment the server cannot reach: an agent near the equipment publishes with its own credentials',
};

export const DEVICE_TYPE_LABELS: Record<DeviceType, string> = { PLC: 'PLC', ENERGY_METER: 'Energy meter', SENSOR: 'Sensor' };
export const DATA_TYPE_LABELS: Record<TagDataType, string> = { FLOAT: 'Float', INTEGER: 'Integer', BOOLEAN: 'Boolean' };

export const ACTIVE_FILTER = [
  { value: 'true', label: 'Active' },
  { value: 'false', label: 'Inactive' },
];

export const CONNECTIVITY_FILTER = [
  { value: 'ONLINE', label: 'Online' },
  { value: 'OFFLINE', label: 'Offline' },
  { value: 'UNKNOWN', label: 'Never seen' },
];

export function optionsOf<K extends string>(labels: Record<K, string>) {
  return (Object.keys(labels) as K[]).map((value) => ({ value, label: labels[value] }));
}
