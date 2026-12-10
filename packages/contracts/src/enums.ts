export const ROLES = ['ADMIN', 'OPERATOR'] as const;
export type Role = (typeof ROLES)[number];

/** Connectivity state of a gateway or device as observed by the platform. */
export const CONNECTIVITY_STATUSES = ['UNKNOWN', 'ONLINE', 'OFFLINE'] as const;
export type ConnectivityStatus = (typeof CONNECTIVITY_STATUSES)[number];

export const DEVICE_TYPES = ['PLC', 'ENERGY_METER', 'SENSOR'] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];

/** Field protocol between the gateway and the device. The platform itself only speaks MQTT. */
export const DEVICE_PROTOCOLS = ['MQTT', 'MODBUS_TCP', 'MODBUS_RTU', 'OPC_UA'] as const;
export type DeviceProtocol = (typeof DEVICE_PROTOCOLS)[number];

export const TAG_DATA_TYPES = ['FLOAT', 'INTEGER', 'BOOLEAN'] as const;
export type TagDataType = (typeof TAG_DATA_TYPES)[number];

/** OPC-style data quality reported by the gateway for each reading. */
export const DATA_QUALITIES = ['GOOD', 'UNCERTAIN', 'BAD'] as const;
export type DataQuality = (typeof DATA_QUALITIES)[number];

export const ENTITY_STATES = ['ACTIVE', 'INACTIVE'] as const;
export type EntityState = (typeof ENTITY_STATES)[number];
