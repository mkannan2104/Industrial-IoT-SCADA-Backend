import type { ConnectionTestDto, DeviceDto } from '@industrix/contracts';

export const IDS = {
  device: '2b0c1e7e-5f7c-4d3a-8f0e-7d5b1a2c3d4e',
  gateway: '3c1d2e8f-6a8d-4e4b-9f1f-8e6c2b3d4e5f',
  plant: '4d2e3f90-7b9e-4f5c-8a20-9f7d3c4e5f60',
  test: '5e3f4a01-8c0f-4a6d-9b31-0a8e4d5f6a71',
  otherTest: '6f405b12-9d10-4b7e-8c42-1b9f5e6a7b82',
};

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
  gateway: { id: IDS.gateway, code: 'GW-01', name: 'Line gateway' },
  plant: { id: IDS.plant, code: 'PLANT-A', name: 'Plant A' },
  status: 'ONLINE',
  lastSeenAt: '2026-12-10T10:00:00Z',
  statusChangedAt: '2026-12-10T09:00:00Z',
  offlineTimeoutSeconds: null,
  effectiveOfflineTimeoutSeconds: 60,
  isActive: true,
  tagCount: 0,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

export function connectionTest(patch: Partial<ConnectionTestDto> = {}): ConnectionTestDto {
  return {
    id: IDS.test,
    plantId: IDS.plant,
    gateway: { id: IDS.gateway, code: 'GW-01' },
    device: { id: IDS.device, code: 'EM-01' },
    protocol: 'MODBUS_RTU',
    config: rtuDevice.protocolConfig,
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
