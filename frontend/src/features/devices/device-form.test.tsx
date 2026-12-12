import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDS, connectionTest, plcDevice, rtuDevice } from '@/test/fixtures';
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

const selectProtocol = (label: string) => userEvent.setup().selectOptions(screen.getByLabelText(/^Communication protocol/), label);

describe('DeviceFormModal protocol settings', () => {
  it('shows the stored settings and switches fields with the protocol, keeping each draft', async () => {
    stubFetch();
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);

    expect(screen.getByText('RS-485 (Modbus RTU) settings')).toBeInTheDocument();
    expect(screen.getByText('RS-485 bus. All devices on one serial port must use the same baud rate, parity, data and stop bits; each needs its own slave ID.')).toBeInTheDocument();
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

    await selectProtocol('RS-485 (Modbus RTU)');
    expect(screen.getByLabelText(/^Serial port/)).toHaveValue('/dev/ttyUSB0');
    await selectProtocol('Modbus TCP');
    expect(screen.getByLabelText(/^Host/)).toHaveValue('10.0.0.5');

    await selectProtocol('RS-232');
    expect(screen.getByText('RS-232 settings')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Serial port/)).toHaveValue('');
  });

  it('switches OPC UA fields and keeps policy and mode consistent for a PLC', async () => {
    stubFetch();
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={plcDevice} />);
    expect(screen.getByLabelText('Security mode')).toHaveValue('None');
    expect(screen.getByLabelText('Response timeout (ms)')).toHaveValue(5000);
    expect(screen.queryByLabelText(/^User name/)).not.toBeInTheDocument();
    await userEvent.setup().selectOptions(screen.getByLabelText('Authentication'), 'User name');
    expect(screen.getByLabelText(/^User name/)).toBeInTheDocument();
    expect(screen.getByText(/password is never entered in the platform/)).toBeInTheDocument();
    // Signing requires a policy: choosing a mode picks one so the pair stays valid.
    await userEvent.setup().selectOptions(screen.getByLabelText('Security mode'), 'Sign');
    expect(screen.getByLabelText('Security policy')).toHaveValue('Basic256Sha256');
  });

  it('validates the settings with the contract messages before calling the API', async () => {
    const fetchMock = stubFetch();
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={plcDevice} />);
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
        ? jsonResponse(400, { error: { code: 'VALIDATION_FAILED', message: 'Invalid', details: [{ path: 'protocolConfig.baudRate', message: 'Baud rate not supported by this agent' }] } })
        : undefined,
    );
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);
    await userEvent.setup().selectOptions(screen.getByLabelText('Baud rate'), '9600');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Baud rate not supported by this agent')).toBeInTheDocument();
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
        ? jsonResponse(409, { error: { code: 'TAGS_MAPPED', message: '4 tags have Modbus sources; remove their mappings before switching to Ethernet', details: { count: 4 } } })
        : undefined,
    );
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);
    await selectProtocol('Ethernet (Modbus over TCP/IP)');
    await setField(/^Host/, '10.0.0.9');
    await setField(/^Port/, '9000');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('4 tags have Modbus sources; remove their mappings before switching to Ethernet');
  });
});


describe('DeviceFormModal protocol options', () => {
  const protocolLabels = () => within(screen.getByLabelText(/^Communication protocol/)).getAllByRole('option').map((o) => o.textContent);

  it('offers the protocols of the selected device type and resets one that is no longer offered', async () => {
    stubFetch();
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} />);
    const user = userEvent.setup();
    const type = screen.getByLabelText(/^Type/);

    await user.selectOptions(type, 'Energy meter');
    expect(protocolLabels()).toEqual(['RS-485 (Modbus RTU)', 'RS-232', 'Modbus TCP', 'Ethernet (Modbus over TCP/IP)']);
    await user.selectOptions(type, 'PLC');
    expect(protocolLabels()).toEqual(['OPC UA', 'Modbus TCP', 'Ethernet (Modbus over TCP/IP)']);
    await user.selectOptions(type, 'Sensor');
    expect(protocolLabels()).toEqual(['RS-485 (Modbus RTU)', 'Modbus TCP', 'MQTT']);

    // Modbus TCP is offered for every type, so it stays selected.
    expect(screen.getByLabelText(/^Communication protocol/)).toHaveValue('MODBUS_TCP');
    await user.selectOptions(type, 'PLC');
    expect(screen.getByLabelText(/^Communication protocol/)).toHaveValue('MODBUS_TCP');

    // RS-232 exists for energy meters only: moving to a PLC falls back to the first offered protocol.
    await user.selectOptions(type, 'Energy meter');
    await selectProtocol('RS-232');
    expect(screen.getByLabelText(/^Serial port/)).toBeInTheDocument();
    await user.selectOptions(type, 'PLC');
    expect(screen.getByLabelText(/^Communication protocol/)).toHaveValue('OPC_UA');
    expect(screen.getByLabelText(/^Endpoint URL/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Serial port/)).not.toBeInTheDocument();

    await user.selectOptions(type, 'Sensor');
    expect(screen.getByLabelText(/^Communication protocol/)).toHaveValue('MODBUS_RTU');
    await selectProtocol('MQTT');
    expect(screen.getByText('No field settings: the device publishes to the platform over MQTT itself.')).toBeInTheDocument();
  });
});

describe('DeviceFormModal RS-232 and Ethernet', () => {
  it('shows the serial settings for RS-232 and validates them like RS-485', async () => {
    const fetchMock = stubFetch();
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);
    await selectProtocol('RS-232');
    for (const label of ['Baud rate', 'Data bits', 'Parity', 'Stop bits', 'Slave ID', 'Response timeout (ms)']) expect(screen.getByLabelText(label)).toBeInTheDocument();
    expect(screen.getByLabelText('Baud rate')).toHaveValue('9600');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Serial port is required')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Serial port/)).toHaveAttribute('aria-invalid', 'true');

    await setField(/^Serial port/, 'ttyS0');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Enter a serial device such as /dev/ttyUSB0 or COM3')).toBeInTheDocument();
    expect(calls(fetchMock, 'PATCH')).toHaveLength(0);

    await setField(/^Serial port/, 'COM3');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls(fetchMock, 'PATCH')).toHaveLength(1));
    const body = JSON.parse(calls(fetchMock, 'PATCH')[0]![1]!.body as string);
    expect(body.protocol).toBe('RS232');
    expect(body.protocolConfig).toEqual({ serialPort: 'COM3', baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1, slaveId: 1, timeoutMs: 1000 });
  });

  it('requires host and port for Ethernet (the port has no default) and offers a unit ID', async () => {
    const fetchMock = stubFetch();
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);
    await selectProtocol('Ethernet (Modbus over TCP/IP)');
    expect(screen.getByLabelText(/^Host/)).toHaveValue('');
    expect(screen.getByLabelText(/^Port/)).toHaveValue(null);
    expect(screen.getByLabelText('Response timeout (ms)')).toHaveValue(1000);
    expect(screen.getByLabelText(/^Unit ID/)).toHaveValue(1);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Host is required')).toBeInTheDocument();
    expect(screen.getByText('Port is required')).toBeInTheDocument();
    expect(calls(fetchMock, 'PATCH')).toHaveLength(0);

    await setField(/^Host/, '10.0.0.7');
    await setField(/^Port/, '70000');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Port must be between 1 and 65535')).toBeInTheDocument();

    await setField(/^Port/, '9000');
    await setField(/^Unit ID/, '300');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Unit ID must be/)).toBeInTheDocument();
    expect(calls(fetchMock, 'PATCH')).toHaveLength(0);

    await setField(/^Unit ID/, '5');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls(fetchMock, 'PATCH')).toHaveLength(1));
    const body = JSON.parse(calls(fetchMock, 'PATCH')[0]![1]!.body as string);
    expect(body.protocol).toBe('ETHERNET');
    expect(body.protocolConfig).toEqual({ host: '10.0.0.7', port: 9000, unitId: 5, timeoutMs: 1000 });
  });

  it('shows a required-field message returned by the API next to the field', async () => {
    stubFetch((_url, init) =>
      init?.method === 'PATCH'
        ? jsonResponse(400, { error: { code: 'VALIDATION_FAILED', message: 'Invalid', details: [{ path: 'protocolConfig.port', message: 'Port is required' }] } })
        : undefined,
    );
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);
    await selectProtocol('Ethernet (Modbus over TCP/IP)');
    await setField(/^Host/, '10.0.0.7');
    await setField(/^Port/, '9000');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Port is required')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Port/)).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('DeviceFormModal create', () => {
  const plant = { id: IDS.plant, code: 'PLANT-A', name: 'Plant A', isActive: true };
  const credentials = { username: 'EM-09', password: 'S3cret-once-only', topicPrefix: 'industrix/v1/PLANT-A/EM-09', issuedAt: '2026-12-12T10:00:00Z' };

  it('creates the device in the selected plant and hands over the one-time credentials without caching them', async () => {
    const onCreated = vi.fn();
    const onOpenChange = vi.fn();
    const fetchMock = stubFetch((url, init) => {
      if (init?.method === 'POST') return jsonResponse(201, { data: { device: { ...rtuDevice, id: IDS.otherDevice, code: 'EM-09', name: 'New meter' }, credentials } });
      if (url.startsWith('/api/v1/plants')) return jsonResponse(200, { data: [plant], meta: { page: 1, pageSize: 100, total: 1, totalPages: 1 } });
      return undefined;
    });
    const { client } = renderWithProviders(<DeviceFormModal open onOpenChange={onOpenChange} onCreated={onCreated} />);
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Add device' }));
    expect(await screen.findByText('Select a plant', { selector: 'p' })).toBeInTheDocument();
    expect(calls(fetchMock, 'POST')).toHaveLength(0);

    await within(screen.getByLabelText(/^Plant/)).findByRole('option', { name: 'Plant A (PLANT-A)' });
    await user.selectOptions(screen.getByLabelText(/^Plant/), 'Plant A (PLANT-A)');
    await setField(/^Code/, 'EM-09');
    await setField(/^Name/, 'New meter');
    await user.selectOptions(screen.getByLabelText(/^Type/), 'Energy meter');
    await selectProtocol('Ethernet (Modbus over TCP/IP)');
    await setField(/^Host/, '10.0.0.7');
    await setField(/^Port/, '9000');
    await user.click(screen.getByRole('button', { name: 'Add device' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onCreated.mock.calls[0]![0]).toMatchObject({ credentials: { password: 'S3cret-once-only' } });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(JSON.parse(calls(fetchMock, 'POST')[0]![1]!.body as string)).toEqual({
      plantId: IDS.plant,
      code: 'EM-09',
      name: 'New meter',
      type: 'ENERGY_METER',
      protocol: 'ETHERNET',
      protocolConfig: { host: '10.0.0.7', port: 9000, unitId: 1, timeoutMs: 1000 },
      metadata: {},
    });
    // The secret never stays in the React Query caches.
    await waitFor(() => expect(JSON.stringify(client.getMutationCache().getAll().map((x) => x.state.data))).not.toContain('S3cret-once-only'));
    expect(JSON.stringify(client.getQueryCache().getAll().map((q) => q.state.data))).not.toContain('S3cret-once-only');
  });

  it('keeps plant and code read-only when editing and tests the saved device', async () => {
    stubFetch((url, init) =>
      init?.method === 'POST' ? jsonResponse(202, { data: connectionTest() }) : url.includes('/connection-tests/') ? jsonResponse(200, { data: connectionTest() }) : undefined,
    );
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);
    expect(screen.getByLabelText(/^Plant/)).toHaveAttribute('readonly');
    expect(screen.getByLabelText(/^Code/)).toHaveAttribute('readonly');
    expect(screen.getByText(/Tests the saved device \(EM-01\) with its saved settings/)).toBeInTheDocument();
  });
});

describe('DeviceFormModal connection test', () => {
  it('tests the saved device by id, never the unsaved form values', async () => {
    const fetchMock = stubFetch((url, init) =>
      init?.method === 'POST' ? jsonResponse(202, { data: connectionTest() }) : url.includes('/connection-tests/') ? jsonResponse(200, { data: connectionTest() }) : undefined,
    );
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={rtuDevice} />);
    await setField(/^Serial port/, '/dev/ttyUSB9');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Test connection' }));

    const dialog = await screen.findByRole('dialog', { name: 'Connection test' });
    expect(await within(dialog).findByText('Waiting for the agent of EM-01 to accept the test')).toBeInTheDocument();
    const [url, init] = calls(fetchMock, 'POST')[0]!;
    expect(url).toBe('/api/v1/connection-tests');
    expect(JSON.parse(init!.body as string)).toEqual({ deviceId: IDS.device });
  });

  it('tests a custom node of a saved OPC UA device', async () => {
    const opcTest = connectionTest({ protocol: 'OPC_UA', target: 'ns=2;s=Line1.Speed' });
    const fetchMock = stubFetch((url, init) =>
      init?.method === 'POST' ? jsonResponse(202, { data: opcTest }) : url.includes('/connection-tests/') ? jsonResponse(200, { data: opcTest }) : undefined,
    );
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={plcDevice} />);
    const target = screen.getByLabelText('What to read');
    expect(within(target).getAllByRole('option').map((o) => o.textContent)).toEqual(['Automatic (first mapped tag)', 'Custom node']);
    await userEvent.setup().selectOptions(target, 'Custom node');
    await setField('Node ID', 'Line1.Speed');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Test connection' }));
    expect(screen.getByText('Enter a node ID such as ns=2;s=Line1.Temperature')).toBeInTheDocument();
    expect(calls(fetchMock, 'POST')).toHaveLength(0);

    await setField('Node ID', 'ns=2;s=Line1.Speed');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Test connection' }));
    const dialog = await screen.findByRole('dialog', { name: 'Connection test' });
    expect(await within(dialog).findByText('ns=2;s=Line1.Speed')).toBeInTheDocument();
    expect(JSON.parse(calls(fetchMock, 'POST')[0]![1]!.body as string)).toEqual({ deviceId: IDS.otherDevice, target: { nodeId: 'ns=2;s=Line1.Speed' } });
  });

  it('offers the read target for Ethernet like Modbus TCP, without a TCP-only note', () => {
    stubFetch();
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={{ ...rtuDevice, protocol: 'ETHERNET', protocolConfig: { host: '10.0.0.7', port: 9000, unitId: 1, timeoutMs: 1000 } }} />);
    expect(screen.queryByText(/only verifies that a TCP connection/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('What to read')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeInTheDocument();
  });

  it('offers no connection test for MQTT devices or when creating', () => {
    stubFetch();
    const { unmount } = renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} device={{ ...rtuDevice, type: 'SENSOR', protocol: 'MQTT', protocolConfig: {} }} />);
    expect(screen.queryByRole('button', { name: 'Test connection' })).not.toBeInTheDocument();
    unmount();
    renderWithProviders(<DeviceFormModal open onOpenChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Test connection' })).not.toBeInTheDocument();
  });
});
