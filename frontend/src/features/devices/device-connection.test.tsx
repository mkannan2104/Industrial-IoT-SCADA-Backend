import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDS, connectionTest, rtuDevice, tag } from '@/test/fixtures';
import { jsonResponse, renderWithProviders } from '@/test/render';
import { DeviceConnection } from './device-detail';

afterEach(() => vi.unstubAllGlobals());

const previous = connectionTest({
  id: IDS.otherTest,
  status: 'FAILED',
  finishedAt: '2026-12-10T10:00:04Z',
  error: { code: 'RS485_CRC_ERROR', message: 'CRC errors on 3 of 3 frames', hint: null },
});

const tags = [tag(), tag({ id: IDS.otherTag, key: 'current', name: 'Current', source: null })];

const postBody = (fetchMock: ReturnType<typeof vi.fn>) => {
  const post = (fetchMock.mock.calls as unknown as [string, RequestInit | undefined][]).find(([, init]) => init?.method === 'POST');
  return post ? JSON.parse(String(post[1]?.body)) : undefined;
};

function stubApi() {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return jsonResponse(202, { data: connectionTest() });
    if (url.includes(`/connection-tests/${IDS.otherTest}`)) return jsonResponse(200, { data: previous });
    if (url.includes(`/connection-tests/${IDS.test}`)) return jsonResponse(200, { data: connectionTest() });
    if (url.startsWith('/api/v1/tags')) return jsonResponse(200, { data: tags, meta: { page: 1, pageSize: 500, total: tags.length, totalPages: 1 } });
    return jsonResponse(200, { data: [previous] });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('DeviceConnection', () => {
  it('shows saved settings, the summary and recent tests', async () => {
    const fetchMock = stubApi();
    renderWithProviders(<DeviceConnection device={rtuDevice} canTest />);
    expect(screen.getByText('RS-485 (Modbus RTU) · /dev/ttyUSB0 · 19200 8E1 · slave 3')).toBeInTheDocument();
    expect(screen.getByText('Serial port')).toBeInTheDocument();
    expect(screen.getByText('Even')).toBeInTheDocument();
    expect(screen.getByText('1000 ms')).toBeInTheDocument();

    const table = await screen.findByRole('table', { name: 'Recent connection tests' });
    expect(await within(table).findByText('RS485_CRC_ERROR')).toBeInTheDocument();
    expect(within(table).getByText('Failed')).toBeInTheDocument();
    expect(within(table).getByText('Ada Admin')).toBeInTheDocument();
    expect(within(table).getByText('4.0 s')).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`/api/v1/connection-tests?deviceId=${IDS.device}&limit=10`);
  });

  it('tests the saved device by id', async () => {
    const fetchMock = stubApi();
    renderWithProviders(<DeviceConnection device={rtuDevice} canTest />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Test connection' }));
    const dialog = await screen.findByRole('dialog', { name: 'Connection test' });
    expect(await within(dialog).findByText('Waiting for the agent of EM-01 to accept the test')).toBeInTheDocument();
    const post = (fetchMock.mock.calls as unknown as [string, RequestInit | undefined][]).find(([, init]) => init?.method === 'POST')!;
    expect(post[0]).toBe('/api/v1/connection-tests');
    expect(JSON.parse(post[1]!.body as string)).toEqual({ deviceId: IDS.device });
  });

  it('opens a previous run from the history', async () => {
    stubApi();
    renderWithProviders(<DeviceConnection device={rtuDevice} canTest />);
    await userEvent.setup().click(await screen.findByText('RS485_CRC_ERROR'));
    const dialog = await screen.findByRole('dialog', { name: 'Connection test' });
    expect(await within(dialog).findByText('CRC errors on 3 of 3 frames')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Run again' })).toBeInTheDocument();
  });

  it('hides the test button for operators', () => {
    stubApi();
    renderWithProviders(<DeviceConnection device={rtuDevice} canTest={false} />);
    expect(screen.queryByRole('button', { name: 'Test connection' })).not.toBeInTheDocument();
  });

  it('reads a mapped tag of the device when selected', async () => {
    const fetchMock = stubApi();
    renderWithProviders(<DeviceConnection device={rtuDevice} canTest />);
    const select = screen.getByLabelText('What to read');
    await within(select).findByRole('option', { name: 'Tag voltage — Voltage' });
    // Unmapped tags cannot be read by the agent, so they are not offered.
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Automatic (first mapped tag)', 'Tag voltage — Voltage', 'Custom register']);
    expect((fetchMock.mock.calls as unknown as [string][]).some(([u]) => u === `/api/v1/tags?pageSize=500&sortBy=key&isActive=true&deviceId=${IDS.device}`)).toBe(true);

    await userEvent.setup().selectOptions(select, 'Tag voltage — Voltage');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Test connection' }));
    const dialog = await screen.findByRole('dialog', { name: 'Connection test' });
    expect(postBody(fetchMock)).toEqual({ deviceId: IDS.device, target: { tagId: IDS.tag } });
    expect(await within(dialog).findByText('Tag voltage · Holding register 0 · uint16 · × 0.1')).toBeInTheDocument();
    expect(within(dialog).getByText('Reads:')).toBeInTheDocument();
  });

  it('reads a custom register and validates its address first', async () => {
    const fetchMock = stubApi();
    renderWithProviders(<DeviceConnection device={rtuDevice} canTest />);
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('What to read'), 'Custom register');
    await user.selectOptions(screen.getByLabelText('Register type'), 'Input register');
    const address = screen.getByLabelText('Address');
    await user.clear(address);
    await user.type(address, '70000');
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(screen.getByText('Address must be between 0 and 65535')).toBeInTheDocument();
    expect(address).toHaveAttribute('aria-invalid', 'true');
    expect(postBody(fetchMock)).toBeUndefined();

    await user.clear(address);
    await user.type(address, '30');
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    await screen.findByRole('dialog', { name: 'Connection test' });
    expect(postBody(fetchMock)).toEqual({ deviceId: IDS.device, target: { registerType: 'input', address: 30 } });
  });

  it('shows what each previous run read', async () => {
    stubApi();
    renderWithProviders(<DeviceConnection device={rtuDevice} canTest />);
    const table = await screen.findByRole('table', { name: 'Recent connection tests' });
    expect(await within(table).findByText('Tag voltage · Holding register 0 · uint16 · × 0.1')).toBeInTheDocument();
  });
});
