import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeviceConfigDto } from '@industrix/contracts';
import { IDS, connectionTest, deviceConfig, rtuDevice } from '@/test/fixtures';
import { jsonResponse, renderWithProviders } from '@/test/render';

vi.mock('@/hooks/use-session', () => ({
  useSession: () => ({ status: 'authenticated', accessToken: 't', expiresAt: 0, user: { id: 'a', email: 'a@x.io', fullName: 'Ada Admin', role: 'ADMIN', plantIds: [] } }),
  useCan: () => true,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/realtime-client', () => ({
  realtime: { on: () => () => undefined, subscribePlant: () => () => undefined, onStatus: () => () => undefined, getStatus: () => 'connected' },
}));

const { DevicesList } = await import('./devices-list');
const { DeviceDetail } = await import('./device-detail');

afterEach(() => vi.unstubAllGlobals());

const SECRET = 'S3cret-once-only';
const credentials = { username: 'EM-09', password: SECRET, topicPrefix: 'industrix/v1/PLANT-A/EM-09', issuedAt: '2026-12-12T10:00:00Z' };
const page = <T,>(data: T[]) => ({ data, meta: { page: 1, pageSize: 20, total: data.length, totalPages: 1 } });
const plant = { id: IDS.plant, code: 'PLANT-A', name: 'Plant A', isActive: true };

type Call = [string, RequestInit | undefined];
const calls = (fetchMock: ReturnType<typeof vi.fn>, method: string) =>
  (fetchMock.mock.calls as unknown as Call[]).filter(([, init]) => (init?.method ?? 'GET') === method);

/** Nothing the page loads (or caches) may contain the secret outside the dialog. */
const cached = (client: { getQueryCache: () => { getAll: () => { state: { data: unknown } }[] }; getMutationCache: () => { getAll: () => { state: { data: unknown } }[] } }) =>
  JSON.stringify([...client.getQueryCache().getAll(), ...client.getMutationCache().getAll()].map((x) => x.state.data));

describe('one-time credentials after creating a device', () => {
  it('shows the password once, then drops it', async () => {
    const created = { ...rtuDevice, id: IDS.otherDevice, code: 'EM-09', name: 'New meter' };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse(201, { data: { device: created, credentials } });
      if (url.startsWith('/api/v1/plants')) return jsonResponse(200, page([plant]));
      return jsonResponse(200, page([]));
    });
    vi.stubGlobal('fetch', fetchMock);
    const { client } = renderWithProviders(<DevicesList />);
    const user = userEvent.setup();

    await user.click(screen.getAllByRole('button', { name: 'Add device' })[0]!);
    const form = await screen.findByRole('dialog', { name: 'Add device' });
    await within(within(form).getByLabelText(/^Plant/)).findByRole('option', { name: 'Plant A (PLANT-A)' });
    await user.selectOptions(within(form).getByLabelText(/^Plant/), 'Plant A (PLANT-A)');
    await user.type(within(form).getByLabelText(/^Code/), 'EM-09');
    await user.type(within(form).getByLabelText(/^Name/), 'New meter');
    await user.type(within(form).getByLabelText(/^Host/), '10.0.0.5');
    await user.click(within(form).getByRole('button', { name: 'Add device' }));

    const dialog = await screen.findByRole('dialog', { name: 'MQTT credentials — New meter' });
    expect(within(dialog).getByText('EM-09')).toBeInTheDocument();
    expect(within(dialog).getByText(SECRET)).toBeInTheDocument();
    expect(within(dialog).getByText('industrix/v1/PLANT-A/EM-09', { selector: 'code' })).toBeInTheDocument();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/shown only once/);
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/device's agent needs it/);
    expect(calls(fetchMock, 'POST')).toHaveLength(1);
    // The create form has closed and nothing keeps the secret except the dialog.
    expect(screen.queryByRole('dialog', { name: 'Add device' })).not.toBeInTheDocument();
    expect(cached(client)).not.toContain(SECRET);

    // The dialog can only be dismissed after the user confirms having stored the password.
    const done = within(dialog).getByRole('button', { name: 'Done' });
    expect(done).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(done);
    await waitFor(() => expect(screen.queryByText(SECRET)).not.toBeInTheDocument());
    expect(screen.queryByRole('dialog', { name: /MQTT credentials/ })).not.toBeInTheDocument();
    expect(cached(client)).not.toContain(SECRET);
  });
});

describe('starting the device agent and testing right after creating', () => {
  const created = { ...rtuDevice, id: IDS.otherDevice, code: 'EM-09', name: 'New meter' };
  const expectedEnv = [
    `INDUSTRIX_API_URL=${window.location.origin}`,
    'INDUSTRIX_MQTT_URL=mqtt://<broker-host>:1883',
    'INDUSTRIX_DEVICE_CODE=EM-09',
    `INDUSTRIX_DEVICE_SECRET=${SECRET}`,
  ].join('\n');

  function stubCreate(device = created) {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && url === '/api/v1/connection-tests') return jsonResponse(202, { data: connectionTest({ id: IDS.test, status: 'PENDING', device: { id: IDS.otherDevice, code: 'EM-09' } }) });
      if (init?.method === 'POST') return jsonResponse(201, { data: { device, credentials } });
      if (url.startsWith('/api/v1/connection-tests/')) return jsonResponse(200, { data: connectionTest({ id: IDS.test, status: 'PENDING', device: { id: IDS.otherDevice, code: 'EM-09' } }) });
      if (url.startsWith('/api/v1/plants')) return jsonResponse(200, page([plant]));
      return jsonResponse(200, page([]));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  async function createDevice(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getAllByRole('button', { name: 'Add device' })[0]!);
    const form = await screen.findByRole('dialog', { name: 'Add device' });
    await within(within(form).getByLabelText(/^Plant/)).findByRole('option', { name: 'Plant A (PLANT-A)' });
    await user.selectOptions(within(form).getByLabelText(/^Plant/), 'Plant A (PLANT-A)');
    await user.type(within(form).getByLabelText(/^Code/), 'EM-09');
    await user.type(within(form).getByLabelText(/^Name/), 'New meter');
    await user.type(within(form).getByLabelText(/^Host/), '10.0.0.5');
    await user.click(within(form).getByRole('button', { name: 'Add device' }));
    return screen.findByRole('dialog', { name: 'MQTT credentials — New meter' });
  }

  it('shows the agent environment with the issued credentials and a broker placeholder, then drops it', async () => {
    stubCreate();
    const { client } = renderWithProviders(<DevicesList />);
    const user = userEvent.setup();
    const dialog = await createDevice(user);

    expect(within(dialog).getByRole('heading', { name: 'Start the device agent' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Device agent environment').textContent).toBe(expectedEnv);
    expect(within(dialog).getByText(/docker compose --profile agent up -d agent/)).toBeInTheDocument();
    expect(within(dialog).getByText('npm run agent')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Copy environment' })).toBeInTheDocument();
    expect(cached(client)).not.toContain(SECRET);

    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByLabelText('Device agent environment')).not.toBeInTheDocument());
    expect(document.body.textContent).not.toContain(SECRET);
    expect(cached(client)).not.toContain(SECRET);
  });

  it('copies the environment block to the clipboard', async () => {
    stubCreate();
    renderWithProviders(<DevicesList />);
    const user = userEvent.setup();
    const dialog = await createDevice(user);
    // user-event installs its clipboard stub on setup().
    await user.click(within(dialog).getByRole('button', { name: 'Copy environment' }));
    expect(await navigator.clipboard.readText()).toBe(expectedEnv);
    expect(await within(dialog).findByRole('button', { name: 'Environment copied' })).toBeInTheDocument();
  });

  it('opens the connection test for the new device straight from the credentials dialog', async () => {
    const fetchMock = stubCreate();
    renderWithProviders(<DevicesList />);
    const user = userEvent.setup();
    const dialog = await createDevice(user);

    await user.click(within(dialog).getByRole('button', { name: 'Test connection' }));
    const test = await screen.findByRole('dialog', { name: 'Connection test' });
    expect(within(test).getByText('EM-09')).toBeInTheDocument();
    const testPost = calls(fetchMock, 'POST').find(([url]) => url === '/api/v1/connection-tests');
    expect(JSON.parse(testPost![1]!.body as string)).toEqual({ deviceId: IDS.otherDevice });
  });

  it('offers no connection test for MQTT devices but still shows the environment', async () => {
    stubCreate({ ...created, type: 'SENSOR', protocol: 'MQTT', protocolConfig: {} });
    renderWithProviders(<DevicesList />);
    const user = userEvent.setup();
    await user.click(screen.getAllByRole('button', { name: 'Add device' })[0]!);
    const form = await screen.findByRole('dialog', { name: 'Add device' });
    await within(within(form).getByLabelText(/^Plant/)).findByRole('option', { name: 'Plant A (PLANT-A)' });
    await user.selectOptions(within(form).getByLabelText(/^Plant/), 'Plant A (PLANT-A)');
    await user.type(within(form).getByLabelText(/^Code/), 'EM-09');
    await user.type(within(form).getByLabelText(/^Name/), 'New meter');
    await user.selectOptions(within(form).getByLabelText(/^Type/), 'Sensor');
    await user.selectOptions(within(form).getByLabelText(/^Communication protocol/), 'MQTT');
    await user.click(within(form).getByRole('button', { name: 'Add device' }));
    const dialog = await screen.findByRole('dialog', { name: 'MQTT credentials — New meter' });
    expect(within(dialog).queryByRole('button', { name: 'Test connection' })).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText('Device agent environment')).toBeInTheDocument();
  });
});

describe('rotating credentials on the device page', () => {
  const rotated = { ...credentials, username: 'EM-01', password: 'Rotated-secret-9', topicPrefix: 'industrix/v1/PLANT-A/EM-01', issuedAt: '2026-12-12T11:00:00Z' };

  function stub(config: DeviceConfigDto = deviceConfig()) {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && url === `/api/v1/devices/${IDS.device}/rotate-credentials`) return jsonResponse(201, { data: { device: rtuDevice, credentials: rotated } });
      if (url === `/api/v1/devices/${IDS.device}`) return jsonResponse(200, { data: rtuDevice });
      if (url.startsWith(`/api/v1/devices/${IDS.device}/config`)) return jsonResponse(200, { data: config });
      if (url.startsWith('/api/v1/telemetry/latest')) return jsonResponse(200, { data: [] });
      return jsonResponse(200, page([]));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('shows credential metadata, confirms, then shows the new password once', async () => {
    const fetchMock = stub();
    const { client } = renderWithProviders(<DeviceDetail id={IDS.device} />);
    const user = userEvent.setup();

    expect(await screen.findByText('Credentials issued')).toBeInTheDocument();
    expect(screen.getByText('Plant A')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Rotate credentials' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Rotate credentials for Main meter?' });
    expect(calls(fetchMock, 'POST')).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Rotate credentials' }));

    const dialog = await screen.findByRole('dialog', { name: 'MQTT credentials — Main meter' });
    expect(within(dialog).getByText('Rotated-secret-9')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Device agent environment').textContent).toContain('INDUSTRIX_DEVICE_SECRET=Rotated-secret-9');
    expect(within(dialog).getByRole('button', { name: 'Test connection' })).toBeInTheDocument();
    expect(calls(fetchMock, 'POST')[0]![0]).toBe(`/api/v1/devices/${IDS.device}/rotate-credentials`);
    expect(cached(client)).not.toContain('Rotated-secret-9');

    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByText('Rotated-secret-9')).not.toBeInTheDocument());
    expect(cached(client)).not.toContain('Rotated-secret-9');
  });

  it('does not rotate when the confirmation is cancelled', async () => {
    const fetchMock = stub();
    renderWithProviders(<DeviceDetail id={IDS.device} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Rotate credentials' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(calls(fetchMock, 'POST')).toHaveLength(0);
    expect(screen.queryByText('Rotated-secret-9')).not.toBeInTheDocument();
  });
});
