import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDS, connectionTest, rtuDevice } from '@/test/fixtures';
import { jsonResponse, renderWithProviders } from '@/test/render';

vi.mock('@/hooks/use-session', () => ({
  useSession: () => ({ status: 'authenticated', accessToken: 't', expiresAt: 0, user: { id: 'a', email: 'a@x.io', fullName: 'Ada Admin', role: 'ADMIN', plantIds: [] } }),
  useCan: () => true,
}));

const { DeviceFormModal } = await import('./device-form');

afterEach(() => vi.unstubAllGlobals());

const emptyPage = { data: [], meta: { page: 1, pageSize: 100, total: 0, totalPages: 0 } };

function stubFetch(handler?: (url: string, init?: RequestInit) => Response | undefined) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => handler?.(url, init) ?? jsonResponse(200, emptyPage));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const calls = (fetchMock: ReturnType<typeof stubFetch>, method: string) =>
  (fetchMock.mock.calls as unknown as [string, RequestInit | undefined][]).filter(([, init]) => (init?.method ?? 'GET') === method);

async function setField(label: string | RegExp, value: string) {
  const user = userEvent.setup();
  const input = screen.getByLabelText(label);
  await user.clear(input);
  if (value) await user.type(input, value);
}

const selectProtocol = (label: string) => userEvent.setup().selectOptions(screen.getByLabelText(/^Protocol/), label);

describe('DeviceFormModal protocol settings', () => {
  it('shows the stored settings and switches fields with the protocol, keeping each draft', async () => {
    stubFetch();
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);

    expect(screen.getByText('Modbus RTU settings')).toBeInTheDocument();
    expect(screen.getByText('All devices on one serial port must use the same baud rate, parity, data and stop bits; each needs its own slave ID.')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Serial port/)).toHaveValue('/dev/ttyUSB0');
    expect(screen.getByLabelText('Baud rate')).toHaveValue('19200');
    expect(screen.getByLabelText('Parity')).toHaveValue('even');
    expect(screen.getByLabelText('Slave ID')).toHaveValue(3);

    await selectProtocol('Modbus TCP');
    expect(screen.queryByLabelText(/^Serial port/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Host/)).toHaveValue('');
    expect(screen.getByLabelText('Port')).toHaveValue(502);
    expect(screen.getByLabelText('Unit ID')).toHaveValue(1);
    expect(screen.getByLabelText('Response timeout (ms)')).toHaveValue(1000);
    await setField(/^Host/, '10.0.0.5');

    await selectProtocol('Modbus RTU');
    expect(screen.getByLabelText(/^Serial port/)).toHaveValue('/dev/ttyUSB0');
    await selectProtocol('Modbus TCP');
    expect(screen.getByLabelText(/^Host/)).toHaveValue('10.0.0.5');

    await selectProtocol('OPC UA');
    expect(screen.getByLabelText('Security mode')).toHaveValue('None');
    expect(screen.getByLabelText('Response timeout (ms)')).toHaveValue(5000);
    expect(screen.queryByLabelText(/^User name/)).not.toBeInTheDocument();
    await userEvent.setup().selectOptions(screen.getByLabelText('Authentication'), 'User name');
    expect(screen.getByLabelText(/^User name/)).toBeInTheDocument();
    expect(screen.getByText(/password is never entered in the platform/)).toBeInTheDocument();
    // Signing requires a policy: choosing a mode picks one so the pair stays valid.
    await userEvent.setup().selectOptions(screen.getByLabelText('Security mode'), 'Sign');
    expect(screen.getByLabelText('Security policy')).toHaveValue('Basic256Sha256');

    await selectProtocol('MQTT');
    expect(screen.getByText('No field settings: the device publishes through the gateway.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Test connection' })).not.toBeInTheDocument();
  });

  it('validates the settings with the contract messages before calling the API', async () => {
    const fetchMock = stubFetch();
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);
    await selectProtocol('Modbus TCP');
    await setField(/^Host/, 'bad host!');
    await setField('Port', '70000');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Enter an IPv4 address (e.g. 192.168.1.20) or a host name')).toBeInTheDocument();
    expect(screen.getByText('Port must be between 1 and 65535')).toBeInTheDocument();
    expect(screen.getByLabelText('Port')).toHaveAttribute('aria-invalid', 'true');

    await selectProtocol('OPC UA');
    await userEvent.setup().selectOptions(screen.getByLabelText('Authentication'), 'User name');
    await setField(/^Endpoint URL/, 'http://plc');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Enter an endpoint such as opc.tcp://192.168.1.30:4840')).toBeInTheDocument();
    expect(screen.getByText('User name is required for username authentication')).toBeInTheDocument();
    expect(calls(fetchMock, 'PATCH')).toHaveLength(0);
  });

  it('sends typed settings and shows server field errors next to the input', async () => {
    const fetchMock = stubFetch((_url, init) =>
      init?.method === 'PATCH'
        ? jsonResponse(400, { error: { code: 'VALIDATION_FAILED', message: 'Invalid', details: [{ path: 'protocolConfig.baudRate', message: 'Baud rate not supported by this gateway' }] } })
        : undefined,
    );
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);
    await userEvent.setup().selectOptions(screen.getByLabelText('Baud rate'), '9600');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Baud rate not supported by this gateway')).toBeInTheDocument();
    expect(screen.getByLabelText('Baud rate')).toHaveAttribute('aria-invalid', 'true');
    const [url, init] = calls(fetchMock, 'PATCH')[0]!;
    expect(url).toBe(`/api/v1/devices/${IDS.device}`);
    expect(JSON.parse(init!.body as string).protocolConfig).toEqual({ serialPort: '/dev/ttyUSB0', baudRate: 9600, dataBits: 8, parity: 'even', stopBits: 1, slaveId: 3, timeoutMs: 1000 });
  });
});

describe('DeviceFormModal conflicts', () => {
  it('shows RS-485 bus conflicts next to the conflicting settings', async () => {
    stubFetch((_url, init) =>
      init?.method === 'PATCH'
        ? jsonResponse(409, {
            error: {
              code: 'BUS_CONFLICT',
              message: 'Settings conflict with other devices on /dev/ttyUSB0',
              details: [
                { path: 'protocolConfig.baudRate', message: 'Other devices on /dev/ttyUSB0 use 9600 baud; all devices on one RS-485 line must use the same settings' },
                { path: 'protocolConfig.slaveId', message: 'Slave ID 3 is already used by EM-002 on /dev/ttyUSB0' },
              ],
            },
          })
        : undefined,
    );
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Slave ID 3 is already used by EM-002 on /dev/ttyUSB0')).toBeInTheDocument();
    expect(screen.getByText(/Other devices on \/dev\/ttyUSB0 use 9600 baud/)).toBeInTheDocument();
    expect(screen.getByLabelText('Slave ID')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Baud rate')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Settings conflict with other devices on /dev/ttyUSB0')).not.toBeInTheDocument();
  });

  it('shows a Modbus TCP unit conflict at the unit ID', async () => {
    stubFetch((_url, init) =>
      init?.method === 'PATCH'
        ? jsonResponse(409, { error: { code: 'BUS_CONFLICT', message: 'Conflict', details: [{ path: 'protocolConfig.unitId', message: 'Unit 1 at 192.168.1.20:502 is already used by EM-002' }] } })
        : undefined,
    );
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);
    await selectProtocol('Modbus TCP');
    await setField(/^Host/, '192.168.1.20');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Unit 1 at 192.168.1.20:502 is already used by EM-002')).toBeInTheDocument();
    expect(screen.getByLabelText('Unit ID')).toHaveAttribute('aria-invalid', 'true');
  });

  it('explains that mapped tags block a protocol family change', async () => {
    stubFetch((_url, init) =>
      init?.method === 'PATCH'
        ? jsonResponse(409, { error: { code: 'TAGS_MAPPED', message: '4 tags have Modbus sources; remove their mappings before switching to OPC UA', details: { count: 4 } } })
        : undefined,
    );
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);
    await selectProtocol('OPC UA');
    await setField(/^Endpoint URL/, 'opc.tcp://10.0.0.9:4840');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('4 tags have Modbus sources; remove their mappings before switching to OPC UA');
  });
});

describe('DeviceFormModal connection test', () => {
  it('tests the unsaved settings on the device gateway', async () => {
    const fetchMock = stubFetch((url, init) =>
      init?.method === 'POST' ? jsonResponse(202, { data: connectionTest({ device: null }) }) : url.includes('/connection-tests/') ? jsonResponse(200, { data: connectionTest({ device: null }) }) : undefined,
    );
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);

    await setField(/^Serial port/, '');
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeDisabled();
    expect(screen.getByText('Complete the settings to test')).toBeInTheDocument();

    await setField(/^Serial port/, '/dev/ttyUSB1');
    await setField('Slave ID', '5');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Test connection' }));

    const dialog = await screen.findByRole('dialog', { name: 'Connection test' });
    expect(await within(dialog).findByText('Waiting for gateway GW-01 to accept the test')).toBeInTheDocument();
    expect(within(dialog).getByText('Unsaved settings')).toBeInTheDocument();
    const [url, init] = calls(fetchMock, 'POST')[0]!;
    expect(url).toBe('/api/v1/connection-tests');
    expect(JSON.parse(init!.body as string)).toEqual({
      gatewayId: IDS.gateway,
      protocol: 'MODBUS_RTU',
      protocolConfig: { serialPort: '/dev/ttyUSB1', baudRate: 19200, dataBits: 8, parity: 'even', stopBits: 1, slaveId: 5, timeoutMs: 1000 },
    });
  });

  it('tests a custom node of unsaved OPC UA settings', async () => {
    const fetchMock = stubFetch((url, init) =>
      init?.method === 'POST' ? jsonResponse(202, { data: connectionTest({ device: null, protocol: 'OPC_UA', target: 'ns=2;s=Line1.Speed' }) }) : url.includes('/connection-tests/') ? jsonResponse(200, { data: connectionTest({ device: null, protocol: 'OPC_UA', target: 'ns=2;s=Line1.Speed' }) }) : undefined,
    );
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);
    await selectProtocol('OPC UA');
    await setField(/^Endpoint URL/, 'opc.tcp://10.0.0.9:4840');
    const target = screen.getByLabelText('What to read');
    expect(within(target).getAllByRole('option').map((o) => o.textContent)).toEqual(['Default (ServerStatus.State)', 'Custom node']);
    await userEvent.setup().selectOptions(target, 'Custom node');
    await setField('Node ID', 'Line1.Speed');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Test connection' }));
    expect(screen.getByText('Enter a node ID such as ns=2;s=Line1.Temperature')).toBeInTheDocument();
    expect(calls(fetchMock, 'POST')).toHaveLength(0);

    await setField('Node ID', 'ns=2;s=Line1.Speed');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Test connection' }));
    const dialog = await screen.findByRole('dialog', { name: 'Connection test' });
    expect(await within(dialog).findByText('ns=2;s=Line1.Speed')).toBeInTheDocument();
    expect(JSON.parse(calls(fetchMock, 'POST')[0]![1]!.body as string)).toMatchObject({ gatewayId: IDS.gateway, protocol: 'OPC_UA', target: { nodeId: 'ns=2;s=Line1.Speed' } });
  });

  it('needs a gateway before a new device can be tested', async () => {
    stubFetch();
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} />);
    await setField(/^Host/, '10.0.0.5');
    await waitFor(() => expect(screen.getByText('Select a gateway to test')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeDisabled();
  });
});
