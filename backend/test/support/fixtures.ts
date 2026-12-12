import type { GatewayWithCredentials } from '@industrix/contracts';
import type { TestApp } from './app.js';

export interface Topology {
  plant: { id: string; code: string };
  gateway: GatewayWithCredentials;
  device: { id: string; code: string };
  tags: Record<string, { id: string; key: string }>;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Energy-meter tags with the Modbus registers the gateway reads them from. */
export const ENERGY_TAGS = [
  { key: 'voltage', name: 'Voltage L1-N', dataType: 'FLOAT', unit: 'V', pollingIntervalMs: 1000, rangeMin: 0, rangeMax: 500, warnHigh: 245, alarmHigh: 255, source: { registerType: 'holding', address: 0, scale: 0.1 } },
  { key: 'current', name: 'Current L1', dataType: 'FLOAT', unit: 'A', pollingIntervalMs: 1000, rangeMin: 0, rangeMax: 200, source: { registerType: 'holding', address: 1, scale: 0.01 } },
  { key: 'power', name: 'Active power', dataType: 'FLOAT', unit: 'kW', pollingIntervalMs: 1000, rangeMin: 0, rangeMax: 100, source: { registerType: 'holding', address: 2, format: 'float32' } },
  { key: 'temperature', name: 'Enclosure temperature', dataType: 'FLOAT', unit: '°C', pollingIntervalMs: 1000, rangeMin: -40, rangeMax: 150, warnHigh: 60, alarmHigh: 75, source: { registerType: 'input', address: 0, format: 'int16', scale: 0.1 } },
] as const;

/** Creates plant → gateway → energy meter → tags through the public API (the real provisioning path). */
export async function createTopology(t: TestApp, token: string, codes: { plant: string; gateway: string; device: string }): Promise<Topology> {
  const plant = await t.http().post('/api/v1/plants').set(auth(token)).send({ code: codes.plant, name: `Plant ${codes.plant}` }).expect(201);
  const gateway = await t
    .http()
    .post('/api/v1/gateways')
    .set(auth(token))
    .send({ plantId: plant.body.data.id, code: codes.gateway, name: `Gateway ${codes.gateway}`, offlineTimeoutSeconds: 10 })
    .expect(201);
  const device = await t
    .http()
    .post('/api/v1/devices')
    .set(auth(token))
    .send({ gatewayId: gateway.body.data.gateway.id, code: codes.device, name: 'Main incomer meter', type: 'ENERGY_METER', protocol: 'MODBUS_TCP', protocolConfig: { host: '10.20.0.15', unitId: 1 }, offlineTimeoutSeconds: 10 })
    .expect(201);
  const tags: Topology['tags'] = {};
  for (const tag of ENERGY_TAGS) {
    const res = await t.http().post('/api/v1/tags').set(auth(token)).send({ ...tag, deviceId: device.body.data.id }).expect(201);
    tags[tag.key] = { id: res.body.data.id, key: tag.key };
  }
  return {
    plant: { id: plant.body.data.id, code: codes.plant },
    gateway: gateway.body.data,
    device: { id: device.body.data.id, code: codes.device },
    tags,
  };
}
