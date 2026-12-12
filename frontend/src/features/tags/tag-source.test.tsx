import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeviceDto } from '@industrix/contracts';
import { IDS, rtuDevice, tag } from '@/test/fixtures';
import { jsonResponse, renderWithProviders } from '@/test/render';
import { TagFormModal } from './tag-form';
import { TagsTable } from './tags-table';

const opcDevice: DeviceDto = { ...rtuDevice, id: '8b3c9d74-8c30-4e2e-9c65-2d3d2b8c3e23', code: 'PLC-01', name: 'Line PLC', protocol: 'OPC_UA', protocolConfig: { endpointUrl: 'opc.tcp://10.0.0.9:4840' } };
const mqttDevice: DeviceDto = { ...rtuDevice, id: '9c4dae85-9d41-4f3f-8d76-3e4e3c9d4f34', code: 'SNS-01', name: 'Sensor', protocol: 'MQTT', protocolConfig: {} };
const rs232Device: DeviceDto = { ...rtuDevice, id: '0d5ebf96-0e52-4a4a-8e87-4f5f4dae5a45', code: 'EM-232', name: 'Serial meter', protocol: 'RS232' };
const ethernetDevice: DeviceDto = { ...rtuDevice, id: '1e6fc0a7-1f63-4b5b-9f98-5a6a5ebf6b56', code: 'EM-ETH', name: 'Ethernet meter', protocol: 'ETHERNET', protocolConfig: { host: '10.0.0.7', port: 9000, unitId: 1, timeoutMs: 1000 } };
const allDevices = [rtuDevice, opcDevice, mqttDevice, rs232Device, ethernetDevice];
const page = <T,>(data: T[]) => ({ data, meta: { page: 1, pageSize: 100, total: data.length, totalPages: 1 } });

type Call = [string, RequestInit | undefined];

function stubApi(onWrite?: (url: string, init: RequestInit) => Response) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET') return onWrite ? onWrite(url, init!) : jsonResponse(201, { data: tag() });
    const byId = allDevices.find((d) => url.startsWith(`/api/v1/devices/${d.id}`));
    if (byId) return jsonResponse(200, { data: byId });
    if (url.startsWith('/api/v1/devices')) return jsonResponse(200, page(allDevices));
    return jsonResponse(200, page([]));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const writes = (fetchMock: ReturnType<typeof stubApi>) => (fetchMock.mock.calls as unknown as Call[]).filter(([, init]) => (init?.method ?? 'GET') !== 'GET');
const bodyOf = (call: Call | undefined) => JSON.parse(String(call?.[1]?.body));

async function type(label: string | RegExp, value: string) {
  const user = userEvent.setup();
  const input = screen.getByLabelText(label);
  await user.clear(input);
  if (value) await user.type(input, value);
}
const choose = (label: string | RegExp, option: string) => userEvent.setup().selectOptions(screen.getByLabelText(label), option);
const save = (name: string) => userEvent.setup().click(screen.getByRole('button', { name }));

/** Opens the create form with key and name filled in and the given device selected. */
async function createFor(device: DeviceDto) {
  const fetchMock = stubApi();
  renderWithProviders(<TagFormModal open onOpenChange={vi.fn()} />);
  await screen.findByRole('option', { name: `${device.code} — ${device.name}` });
  await choose(/^Device/, `${device.code} — ${device.name}`);
  await type(/^Key/, 'voltage');
  await type(/^Name/, 'Voltage');
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('Tag source: fields per protocol', () => {
  it('asks for a device before showing source fields', async () => {
    stubApi();
    renderWithProviders(<TagFormModal open onOpenChange={vi.fn()} />);
    expect(screen.getByText('Select a device to set where the value is read from.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Register type')).not.toBeInTheDocument();
  });

  it('shows Modbus register fields and adapts them to the register type and format', async () => {
    await createFor(rtuDevice);
    expect(screen.getByLabelText('Register type')).toHaveValue('holding');
    expect(screen.getByText(/0-based protocol address .* "40001" style reference is holding register address 0/)).toBeInTheDocument();
    expect(screen.getByLabelText('Value format')).toHaveValue('uint16');
    expect(screen.getByLabelText('Scale')).toHaveValue(1);
    expect(screen.getByLabelText('Offset')).toHaveValue(0);
    expect(screen.getByText('value = raw × scale + offset')).toBeInTheDocument();
    expect(screen.queryByLabelText('Word order')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Bit')).not.toBeInTheDocument();

    await choose('Value format', 'float32 — IEEE 754 (2 registers)');
    const order = screen.getByLabelText('Word order');
    expect(within(order).getAllByRole('option').map((o) => o.textContent)).toEqual(['High word first (AB CD)', 'Low word first (CD AB)']);

    // Coils hold one bit: the format follows, scaling disappears.
    await choose('Register type', 'Coil');
    expect(screen.getByLabelText('Value format')).toHaveValue('bool');
    expect(within(screen.getByLabelText('Value format')).getAllByRole('option')).toHaveLength(1);
    expect(screen.queryByLabelText('Scale')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Word order')).not.toBeInTheDocument();
  });

  it('defaults boolean tags to a coil and asks for the bit of a holding register', async () => {
    await createFor(rtuDevice);
    await choose(/^Data type/, 'Boolean');
    expect(screen.getByLabelText('Register type')).toHaveValue('coil');
    expect(screen.getByLabelText('Value format')).toHaveValue('bool');
    expect(screen.queryByLabelText('Bit')).not.toBeInTheDocument();

    await choose('Register type', 'Holding register');
    expect(screen.getByLabelText('Value format')).toHaveValue('bool');
    expect(screen.getByLabelText('Bit')).toBeInTheDocument();
    expect(screen.queryByLabelText('Scale')).not.toBeInTheDocument();
  });

  it('shows the node ID for OPC UA and an optional payload field for MQTT', async () => {
    await createFor(opcDevice);
    expect(screen.getByLabelText(/^Node ID/)).toHaveAttribute('placeholder', 'ns=2;s=Line1.Temperature');
    expect(screen.queryByLabelText('Register type')).not.toBeInTheDocument();

    await choose(/^Device/, 'SNS-01 — Sensor');
    expect(screen.queryByLabelText(/^Node ID/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Payload field')).toHaveAttribute('placeholder', 'Tag key');
    expect(screen.getByText("Field in the device's payload; leave empty to use the tag key")).toBeInTheDocument();
  });
});

describe('Tag source: RS-232 and Ethernet', () => {
  it('maps RS-232 tags like Modbus registers', async () => {
    const fetchMock = await createFor(rs232Device);
    expect(screen.getByText(/^RS-232 register the device agent polls for this value\.$/)).toBeInTheDocument();
    expect(screen.getByLabelText('Register type')).toHaveValue('holding');
    expect(screen.getByLabelText('Value format')).toHaveValue('uint16');
    expect(screen.queryByLabelText('Payload field')).not.toBeInTheDocument();

    await save('Create tag');
    expect(await screen.findByText('Address is required')).toBeInTheDocument();
    expect(writes(fetchMock)).toHaveLength(0);

    await type(/^Address/, '12');
    await save('Create tag');
    await waitFor(() => expect(writes(fetchMock)).toHaveLength(1));
    expect(bodyOf(writes(fetchMock)[0])).toMatchObject({
      deviceId: rs232Device.id,
      source: { registerType: 'holding', address: 12, format: 'uint16', wordOrder: 'big', scale: 1, offset: 0 },
    });
  });

  it('requires a Modbus register source for Ethernet tags', async () => {
    const fetchMock = await createFor(ethernetDevice);
    expect(screen.getByText(/^Ethernet \(Modbus over TCP\/IP\) register the device agent polls for this value\.$/)).toBeInTheDocument();
    for (const label of ['Register type', 'Value format', 'Scale', 'Offset']) expect(screen.getByLabelText(label)).toBeInTheDocument();
    expect(screen.queryByLabelText('Payload field')).not.toBeInTheDocument();

    await save('Create tag');
    expect(await screen.findByText('Address is required')).toBeInTheDocument();
    expect(writes(fetchMock)).toHaveLength(0);

    await type(/^Address/, '30');
    await save('Create tag');
    await waitFor(() => expect(writes(fetchMock)).toHaveLength(1));
    expect(bodyOf(writes(fetchMock)[0])).toMatchObject({
      deviceId: ethernetDevice.id,
      source: { registerType: 'holding', address: 30, format: 'uint16', wordOrder: 'big', scale: 1, offset: 0 },
    });
  });
});

describe('Tag source: validation', () => {
  it('reports the contract messages per field without calling the API', async () => {
    const fetchMock = await createFor(rtuDevice);
    await save('Create tag');
    expect(await screen.findByText('Address is required')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Address/)).toHaveAttribute('aria-invalid', 'true');

    await type(/^Address/, '70000');
    await type('Scale', '0');
    await save('Create tag');
    expect(await screen.findByText('Address must be between 0 and 65535')).toBeInTheDocument();
    expect(screen.getByText('Scale must not be 0')).toBeInTheDocument();

    await type(/^Address/, '10');
    await type('Scale', '1');
    await choose('Register type', 'Coil');
    await save('Create tag');
    expect(await screen.findByText('Format bool is for boolean tags')).toBeInTheDocument();
    expect(writes(fetchMock)).toHaveLength(0);
  });

  it('re-validates the kept draft when the data type changes', async () => {
    await createFor(rtuDevice);
    await save('Create tag');
    expect(await screen.findByText('Address is required')).toBeInTheDocument();
    await type(/^Address/, '100');
    await choose(/^Data type/, 'Boolean');
    // The draft (holding register, uint16) is kept and now fails for a boolean tag.
    expect(screen.getByLabelText('Register type')).toHaveValue('holding');
    expect(await screen.findByText('Boolean tags need a coil, a discrete input or a register bit (format bool)')).toBeInTheDocument();
  });

  it('asks for a well-formed OPC UA node ID', async () => {
    await createFor(opcDevice);
    await type(/^Node ID/, 'Line1.Temperature');
    await save('Create tag');
    expect(await screen.findByText('Enter a node ID such as ns=2;s=Line1.Temperature or ns=3;i=1001')).toBeInTheDocument();
  });
});

describe('Tag source: saving', () => {
  it('sends the validated source with defaults applied', async () => {
    const fetchMock = await createFor(rtuDevice);
    await choose('Value format', 'float32 — IEEE 754 (2 registers)');
    await choose('Word order', 'Low word first (CD AB)');
    await type(/^Address/, '100');
    await type('Scale', '0.1');
    await save('Create tag');
    await waitFor(() => expect(writes(fetchMock)).toHaveLength(1));
    const [url] = writes(fetchMock)[0]!;
    expect(url).toBe('/api/v1/tags');
    expect(bodyOf(writes(fetchMock)[0])).toMatchObject({
      deviceId: IDS.device,
      key: 'voltage',
      source: { registerType: 'holding', address: 100, format: 'float32', wordOrder: 'little', scale: 0.1, offset: 0 },
    });
  });

  it('leaves the source out for MQTT tags without a payload field', async () => {
    const fetchMock = await createFor(mqttDevice);
    await save('Create tag');
    await waitFor(() => expect(writes(fetchMock)).toHaveLength(1));
    expect(bodyOf(writes(fetchMock)[0])).not.toHaveProperty('source');
  });

  it('shows server source issues next to the input', async () => {
    const fetchMock = stubApi(() =>
      jsonResponse(400, { error: { code: 'VALIDATION_FAILED', message: 'Invalid', details: [{ path: 'source.address', message: 'Register 100 is not readable on this device' }] } }),
    );
    renderWithProviders(<TagFormModal open onOpenChange={vi.fn()} tag={tag()} />);
    await type(/^Address/, '100');
    await save('Save changes');
    expect(await screen.findByText('Register 100 is not readable on this device')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Address/)).toHaveAttribute('aria-invalid', 'true');
    expect(bodyOf(writes(fetchMock)[0]).source).toEqual({ registerType: 'holding', address: 100, format: 'uint16', wordOrder: 'big', scale: 0.1, offset: 0 });
  });

  it('shows whole-source server issues in the source section', async () => {
    stubApi(() => jsonResponse(400, { error: { code: 'VALIDATION_FAILED', message: 'Invalid', details: [{ path: 'source', message: 'Source does not match the device protocol' }] } }));
    renderWithProviders(<TagFormModal open onOpenChange={vi.fn()} tag={tag()} />);
    await save('Save changes');
    expect(await screen.findByText('Source does not match the device protocol')).toBeInTheDocument();
  });

  it('maps an unmapped tag only on request and then requires the source', async () => {
    const fetchMock = stubApi(() => jsonResponse(200, { data: tag() }));
    const onOpenChange = vi.fn();
    renderWithProviders(<TagFormModal open onOpenChange={onOpenChange} tag={tag({ source: null })} />);
    expect(screen.getByText('Not mapped')).toBeInTheDocument();
    expect(screen.getByText('The device agent cannot poll this tag until its source is set.')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Address/)).not.toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Map source' }));
    await save('Save changes');
    expect(await screen.findByText('Address is required')).toBeInTheDocument();
    expect(writes(fetchMock)).toHaveLength(0);

    await type(/^Address/, '4');
    await save('Save changes');
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(bodyOf(writes(fetchMock)[0]).source).toEqual({ registerType: 'holding', address: 4, format: 'uint16', wordOrder: 'big', scale: 1, offset: 0 });
  });

  it('saves an unmapped tag without touching the source and clears a mapping only explicitly', async () => {
    const fetchMock = stubApi(() => jsonResponse(200, { data: tag() }));
    const { unmount } = renderWithProviders(<TagFormModal open onOpenChange={vi.fn()} tag={tag({ source: null })} />);
    await save('Save changes');
    await waitFor(() => expect(writes(fetchMock)).toHaveLength(1));
    expect(bodyOf(writes(fetchMock)[0])).not.toHaveProperty('source');
    unmount();

    renderWithProviders(<TagFormModal open onOpenChange={vi.fn()} tag={tag()} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Remove mapping' }));
    expect(screen.getByText(/The mapping is removed when you save/)).toBeInTheDocument();
    await save('Save changes');
    await waitFor(() => expect(writes(fetchMock)).toHaveLength(2));
    expect(bodyOf(writes(fetchMock)[1]).source).toBeNull();
  });
});

describe('TagsTable source column', () => {
  it('describes mapped sources and flags unmapped Modbus/OPC UA tags', () => {
    const rows = [
      tag(),
      tag({ id: IDS.otherTag, key: 'current', source: null }),
      tag({ id: '1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9', key: 'temp', source: null, device: { id: mqttDevice.id, code: 'SNS-01', name: 'Sensor', protocol: 'MQTT' } }),
      tag({ id: '2c3d4e5f-6071-4829-93a4-b5c6d7e8f9a0', key: 'speed', source: { nodeId: 'ns=2;s=Line1.Speed' }, device: { id: opcDevice.id, code: 'PLC-01', name: 'Line PLC', protocol: 'OPC_UA' } }),
    ];
    renderWithProviders(<TagsTable rows={rows} loading={false} empty={null} onEdit={vi.fn()} canManage={false} />);
    expect(screen.getByRole('columnheader', { name: 'Source' })).toBeInTheDocument();
    const cells = screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[5]!.textContent);
    expect(cells).toEqual(['Holding register 0 · uint16 · × 0.1', 'Not mapped', 'Tag key', 'ns=2;s=Line1.Speed']);
  });

  it('flags unmapped RS-232 and Ethernet tags', () => {
    const rows = [
      tag({ key: 'a', source: null, device: { id: rs232Device.id, code: 'EM-232', name: 'Serial meter', protocol: 'RS232' } }),
      tag({ id: IDS.otherTag, key: 'b', source: null, device: { id: ethernetDevice.id, code: 'EM-ETH', name: 'Ethernet meter', protocol: 'ETHERNET' } }),
      tag({ id: '2c3d4e5f-6071-4829-93a4-b5c6d7e8f9a0', key: 'c', source: { registerType: 'holding', address: 5, format: 'uint16', wordOrder: 'big', scale: 1, offset: 0 }, device: { id: ethernetDevice.id, code: 'EM-ETH', name: 'Ethernet meter', protocol: 'ETHERNET' } }),
    ];
    renderWithProviders(<TagsTable rows={rows} loading={false} empty={null} onEdit={vi.fn()} canManage={false} />);
    const cells = screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[5]!.textContent);
    expect(cells).toEqual(['Not mapped', 'Not mapped', 'Holding register 5 · uint16']);
  });
});
