import type { ConnectionTestDto, DeviceConfigDto, DeviceDto, TagDto } from '@industrix/contracts';

export const IDS = {
  device: '2b0c1e7e-5f7c-4d3a-8f0e-7d5b1a2c3d4e',
  otherDevice: '8b3c9d74-8c40-4e2e-9c65-2d3d2b8c3e23',
  plant: '4d2e3f90-7b9e-4f5c-8a20-9f7d3c4e5f60',
  test: '5e3f4a01-8c0f-4a6d-9b31-0a8e4d5f6a71',
  otherTest: '6f405b12-9d10-4b7e-8c42-1b9f5e6a7b82',
  tag: '6f1f7a52-6a1e-4f0c-9a43-0b1b0f6a1c01',
  otherTag: '7a2b8c63-7b2f-4d1d-8b54-1c2c1a7b2d12',
};

/** RS-485 meter read by the platform collector (the default collection): no credentials. */
export const rtuDevice: DeviceDto = {
  id: IDS.device,
  code: 'EM-01',
  name: 'Main meter',
  description: null,
  type: 'ENERGY_METER',
  protocol: 'MODBUS_RTU',
  manufacturer: null,
  model: null,
  serialNumber: null,
  protocolConfig: { serialPort: '/dev/ttyUSB0', baudRate: 19200, dataBits: 8, parity: 'even', stopBits: 1, slaveId: 3, timeoutMs: 1000 },
  collection: 'PLATFORM',
  plant: { id: IDS.plant, code: 'PLANT-A', name: 'Plant A' },
  status: 'ONLINE',
  lastSeenAt: '2026-12-10T10:00:00Z',
  statusChangedAt: '2026-12-10T09:00:00Z',
  offlineTimeoutSeconds: null,
  effectiveOfflineTimeoutSeconds: 60,
  metadata: {},
  credentialsIssuedAt: null,
  isActive: true,
  tagCount: 0,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

export const plcDevice: DeviceDto = {
  ...rtuDevice,
  id: IDS.otherDevice,
  code: 'PLC-01',
  name: 'Line PLC',
  type: 'PLC',
  protocol: 'OPC_UA',
  protocolConfig: { endpointUrl: 'opc.tcp://192.168.1.30:4840', securityMode: 'None', securityPolicy: 'None', authentication: 'anonymous', timeoutMs: 5000 },
};

/** The same meter served by a remote agent with its own MQTT credentials. */
export const agentDevice: DeviceDto = { ...rtuDevice, collection: 'REMOTE_AGENT', credentialsIssuedAt: '2026-12-01T00:00:00Z' };

export function connectionTest(patch: Partial<ConnectionTestDto> = {}): ConnectionTestDto {
  return {
    id: IDS.test,
    plantId: IDS.plant,
    device: { id: IDS.device, code: 'EM-01' },
    executedBy: 'COLLECTOR',
    protocol: 'MODBUS_RTU',
    config: rtuDevice.protocolConfig,
    target: 'Tag voltage · Holding register 0 · uint16 · × 0.1',
    status: 'PENDING',
    steps: [],
    summary: null,
    error: null,
    metrics: {},
    requestedBy: { id: 'u1', fullName: 'Ada Admin' },
    requestedAt: '2026-12-10T10:00:00Z',
    acceptedAt: null,
    finishedAt: null,
    expiresAt: '2026-12-10T10:00:30Z',
    ...patch,
  };
}

export const step = (key: string, status: ConnectionTestDto['steps'][number]['status'], label = key, detail: string | null = null, durationMs: number | null = null) => ({
  key,
  label,
  status,
  detail,
  durationMs,
  at: '2026-12-10T10:00:01Z',
});

/** Float tag on the RTU meter, read from holding register 0 with scaling. */
export function tag(patch: Partial<TagDto> = {}): TagDto {
  return {
    id: IDS.tag,
    key: 'voltage',
    name: 'Voltage',
    description: null,
    dataType: 'FLOAT',
    unit: 'V',
    pollingIntervalMs: 1000,
    decimals: 1,
    rangeMin: 0,
    rangeMax: 500,
    alarmLow: null,
    warnLow: null,
    warnHigh: null,
    alarmHigh: null,
    source: { registerType: 'holding', address: 0, format: 'uint16', wordOrder: 'big', scale: 0.1, offset: 0 },
    isActive: true,
    staleAfterMs: 15000,
    device: { id: IDS.device, code: 'EM-01', name: 'Main meter', protocol: 'MODBUS_RTU' },
    plant: { id: IDS.plant, code: 'PLANT-A', name: 'Plant A' },
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...patch,
  };
}

export function deviceConfig(patch: Partial<DeviceConfigDto> = {}): DeviceConfigDto {
  return {
    version: '3f9a1c7e5b2d4f60a1b2c3d4e5f60718',
    generatedAt: '2026-12-10T10:00:00Z',
    plantCode: 'PLANT-A',
    deviceCode: 'EM-01',
    name: 'Main meter',
    collection: 'PLATFORM',
    type: 'ENERGY_METER',
    protocol: 'MODBUS_RTU',
    protocolConfig: rtuDevice.protocolConfig,
    isActive: true,
    tags: [
      { key: 'voltage', name: 'Voltage', dataType: 'FLOAT', unit: 'V', pollingIntervalMs: 1000, source: { registerType: 'holding', address: 0, format: 'uint16', wordOrder: 'big', scale: 0.1, offset: 0 } },
      { key: 'current', name: 'Current', dataType: 'FLOAT', unit: 'A', pollingIntervalMs: 1000, source: null },
    ],
    ...patch,
  };
}
