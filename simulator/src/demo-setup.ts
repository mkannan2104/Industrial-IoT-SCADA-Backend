/**
 * Demo provisioning through the public REST API (demo tooling, NOT part of the platform).
 *
 * Signs in as the seeded administrator and creates, if missing: Plant A and Plant B, gateway GW-001 in
 * Plant A, an energy meter with voltage/current/power/temperature tags, and assigns the seeded operator to
 * Plant A. Gateway credentials are written to simulator/.demo/gateway.json (owner-only permissions).
 * Re-running is safe; an existing gateway gets fresh credentials because secrets cannot be read back.
 */
import { z } from 'zod';
import { loadEnvFiles, requireEnv } from './env.js';
import { writeGatewayFile, DEFAULT_GATEWAY_FILE } from './gateway-file.js';

const PLANTS = [
  { code: 'PLANT-A', name: 'Plant A – Assembly', location: 'Building 1' },
  { code: 'PLANT-B', name: 'Plant B – Packaging', location: 'Building 2' },
] as const;
const GATEWAY = { code: 'GW-001', name: 'Edge gateway 001', offlineTimeoutSeconds: 30 };
const DEVICE = { code: 'EM-001', name: 'Main incomer energy meter', type: 'ENERGY_METER', protocol: 'MODBUS_TCP',
  // Demo address of the meter on the plant LAN; the simulator's simulated field answers for it.
  protocolConfig: { host: '192.168.10.21', port: 502, unitId: 1 },
  manufacturer: 'Generic',
  model: 'EM-3P',
};
const TAGS = [
  { key: 'voltage', name: 'Voltage L1-N', dataType: 'FLOAT', unit: 'V', decimals: 1, pollingIntervalMs: 1000, rangeMin: 0, rangeMax: 500, warnLow: 207, warnHigh: 245, alarmLow: 195, alarmHigh: 255 },
  { key: 'current', name: 'Current L1', dataType: 'FLOAT', unit: 'A', decimals: 1, pollingIntervalMs: 1000, rangeMin: 0, rangeMax: 200, warnHigh: 80, alarmHigh: 100 },
  { key: 'power', name: 'Active power', dataType: 'FLOAT', unit: 'kW', decimals: 2, pollingIntervalMs: 1000, rangeMin: 0, rangeMax: 100 },
  { key: 'temperature', name: 'Enclosure temperature', dataType: 'FLOAT', unit: '°C', decimals: 1, pollingIntervalMs: 1000, rangeMin: -40, rangeMax: 150, warnHigh: 60, alarmHigh: 75 },
] as const;

const entitySchema = z.object({ id: z.string(), code: z.string() });
type Entity = z.infer<typeof entitySchema>;
const credentialsSchema = z.object({ username: z.string(), password: z.string(), issuedAt: z.string() });
const data = <S extends z.ZodType>(schema: S) => z.object({ data: schema });
const errorBodySchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

class Api {
  private token = '';
  constructor(private readonly baseUrl: string) {}

  async login(email: string, password: string): Promise<void> {
    const body = await this.request('POST', '/auth/login', data(z.object({ accessToken: z.string() })), { email, password });
    this.token = body.data.accessToken;
  }

  /** Sends a request and validates the response body against `schema`. */
  async request<S extends z.ZodType>(method: string, path: string, schema: S, body?: unknown): Promise<z.infer<S>> {
    const res = await fetch(`${this.baseUrl}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const json: unknown = text ? JSON.parse(text) : {};
    if (!res.ok) {
      const err = errorBodySchema.safeParse(json);
      const detail = err.success ? `${err.data.error.code} ${err.data.error.message}` : text;
      throw new Error(`${method} ${path} failed with ${res.status}: ${detail}`);
    }
    return schema.parse(json);
  }

  /** Finds an entity by exact code with the list endpoint's search, or creates it. */
  async findOrCreate(path: string, code: string, query: string, create: () => unknown): Promise<{ entity: Entity; created: boolean }> {
    const list = await this.request('GET', `${path}?search=${encodeURIComponent(code)}&pageSize=100${query}`, data(z.array(entitySchema)));
    const existing = list.data.find((e) => e.code === code);
    if (existing) return { entity: existing, created: false };
    const res = await this.request('POST', path, data(entitySchema), create());
    return { entity: res.data, created: true };
  }
}

const say = (msg: string) => process.stdout.write(`${msg}\n`);

async function main(): Promise<void> {
  loadEnvFiles();
  const api = new Api(requireEnv('INDUSTRIX_API_URL'));
  await api.login(requireEnv('SEED_ADMIN_EMAIL'), requireEnv('SEED_ADMIN_PASSWORD'));

  const plants: Entity[] = [];
  for (const p of PLANTS) {
    const { entity, created } = await api.findOrCreate('/plants', p.code, '', () => p);
    plants.push(entity);
    say(`${created ? 'Created' : 'Found  '} plant   ${p.code}`);
  }
  const plantA = plants[0]!;

  // Gateway: creation returns credentials once; an existing gateway gets its credentials rotated.
  const issued = data(z.object({ gateway: entitySchema, credentials: credentialsSchema }));
  const gateways = await api.request('GET', `/gateways?plantId=${plantA.id}&search=${GATEWAY.code}`, data(z.array(entitySchema)));
  const existingGateway = gateways.data.find((g) => g.code === GATEWAY.code);
  const { gateway, credentials } = existingGateway
    ? (await api.request('POST', `/gateways/${existingGateway.id}/rotate-credentials`, issued)).data
    : (await api.request('POST', '/gateways', issued, { ...GATEWAY, plantId: plantA.id })).data;
  say(`${existingGateway ? 'Found   gateway' : 'Created gateway'} ${GATEWAY.code}${existingGateway ? ' (credentials rotated)' : ''}`);

  const { entity: device, created: deviceCreated } = await api.findOrCreate('/devices', DEVICE.code, `&gatewayId=${gateway.id}`, () => ({ ...DEVICE, gatewayId: gateway.id }));
  say(`${deviceCreated ? 'Created' : 'Found  '} device  ${DEVICE.code}`);

  const existingTags = await api.request('GET', `/tags?deviceId=${device.id}&pageSize=500`, data(z.array(z.object({ key: z.string() }))));
  for (const tag of TAGS) {
    if (existingTags.data.some((t) => t.key === tag.key)) {
      say(`Found   tag     ${tag.key}`);
      continue;
    }
    await api.request('POST', '/tags', data(entitySchema.pick({ id: true })), { ...tag, deviceId: device.id });
    say(`Created tag     ${tag.key}`);
  }

  const operatorEmail = requireEnv('SEED_OPERATOR_EMAIL').toLowerCase();
  const users = await api.request('GET', `/users?search=${encodeURIComponent(operatorEmail)}&pageSize=100`, data(z.array(z.object({ id: z.string(), email: z.string() }))));
  const operator = users.data.find((u) => u.email === operatorEmail);
  if (operator) {
    const plantUsers = data(z.array(z.object({ id: z.string() })));
    const assigned = await api.request('GET', `/plants/${plantA.id}/users`, plantUsers);
    const userIds = [...new Set([...assigned.data.map((u) => u.id), operator.id])];
    await api.request('PUT', `/plants/${plantA.id}/users`, plantUsers, { userIds });
    say(`Assigned operator ${operatorEmail} to ${PLANTS[0].code}`);
  } else {
    say(`Operator ${operatorEmail} not found (run "npm run db:seed"); skipped plant assignment`);
  }

  writeGatewayFile({
    plantCode: PLANTS[0].code,
    gatewayCode: GATEWAY.code,
    username: credentials.username,
    password: credentials.password,
    issuedAt: credentials.issuedAt,
    devices: [{ code: DEVICE.code, tags: TAGS.map((t) => t.key) }],
  });
  say(`\nGateway credentials written to ${DEFAULT_GATEWAY_FILE} (mode 600). Start the simulator with: npm run simulator`);
}

main().catch((err: unknown) => {
  process.stderr.write(`Demo setup failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
