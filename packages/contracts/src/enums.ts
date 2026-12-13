export const ROLES = ['ADMIN', 'OPERATOR'] as const;
export type Role = (typeof ROLES)[number];

/** Connectivity state of a device as observed by the platform. */
export const CONNECTIVITY_STATUSES = ['UNKNOWN', 'ONLINE', 'OFFLINE'] as const;
export type ConnectivityStatus = (typeof CONNECTIVITY_STATUSES)[number];

export const DEVICE_TYPES = ['PLC', 'ENERGY_METER', 'SENSOR'] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];

/**
 * Communication protocol of a device. MODBUS_RTU is Modbus over RS-485. The platform itself only speaks MQTT:
 * the device's own agent (software acting for the device) uses the protocol to reach the equipment.
 */
export const DEVICE_PROTOCOLS = ['MODBUS_RTU', 'RS232', 'MODBUS_TCP', 'ETHERNET', 'OPC_UA', 'MQTT'] as const;
export type DeviceProtocol = (typeof DEVICE_PROTOCOLS)[number];

export const PROTOCOL_LABELS: Record<DeviceProtocol, string> = {
  MODBUS_RTU: 'RS-485 (Modbus RTU)',
  RS232: 'RS-232',
  MODBUS_TCP: 'Modbus TCP',
  ETHERNET: 'Ethernet (Modbus over TCP/IP)',
  OPC_UA: 'OPC UA',
  MQTT: 'MQTT',
};

/** Communication protocols offered for each device type. */
export const DEVICE_TYPE_PROTOCOLS: Record<DeviceType, readonly DeviceProtocol[]> = {
  ENERGY_METER: ['MODBUS_RTU', 'RS232', 'MODBUS_TCP', 'ETHERNET'],
  PLC: ['OPC_UA', 'MODBUS_TCP', 'ETHERNET'],
  SENSOR: ['MODBUS_RTU', 'MODBUS_TCP', 'MQTT'],
};

export function protocolSupportedByType(type: DeviceType, protocol: DeviceProtocol): boolean {
  return DEVICE_TYPE_PROTOCOLS[type].includes(protocol);
}

export const TAG_DATA_TYPES = ['FLOAT', 'INTEGER', 'BOOLEAN'] as const;
export type TagDataType = (typeof TAG_DATA_TYPES)[number];

/** OPC-style data quality reported by the device for each reading. */
export const DATA_QUALITIES = ['GOOD', 'UNCERTAIN', 'BAD'] as const;
export type DataQuality = (typeof DATA_QUALITIES)[number];

export const ENTITY_STATES = ['ACTIVE', 'INACTIVE'] as const;
export type EntityState = (typeof ENTITY_STATES)[number];

/**
 * Who reads the equipment.
 *  PLATFORM      the platform's collector service connects to the device directly (network protocols, or serial
 *                adapters attached to the server). No credentials or extra software per device.
 *  REMOTE_AGENT  an agent program runs near the equipment (remote site, isolated network) and publishes with the
 *                device's own MQTT credentials.
 */
export const DATA_COLLECTION_MODES = ['PLATFORM', 'REMOTE_AGENT'] as const;
export type DataCollectionMode = (typeof DATA_COLLECTION_MODES)[number];

export const DATA_COLLECTION_LABELS: Record<DataCollectionMode, string> = {
  PLATFORM: 'Platform (direct connection)',
  REMOTE_AGENT: 'Remote agent',
};
