import type { DeviceProtocol, DeviceType, TagDataType } from '@industrix/contracts';

export const DEVICE_TYPE_LABELS: Record<DeviceType, string> = { PLC: 'PLC', ENERGY_METER: 'Energy meter', SENSOR: 'Sensor' };
export const PROTOCOL_LABELS: Record<DeviceProtocol, string> = { MQTT: 'MQTT', MODBUS_TCP: 'Modbus TCP', MODBUS_RTU: 'Modbus RTU', OPC_UA: 'OPC UA' };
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
