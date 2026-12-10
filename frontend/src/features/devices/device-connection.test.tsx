import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDS, connectionTest, rtuDevice } from '@/test/fixtures';
import { jsonResponse, renderWithProviders } from '@/test/render';
import { DeviceConnection } from './device-detail';

afterEach(() => vi.unstubAllGlobals());

const previous = connectionTest({
  id: IDS.otherTest,
  status: 'FAILED',
  finishedAt: '2026-12-10T10:00:04Z',
  error: { code: 'RS485_CRC_ERROR', message: 'CRC errors on 3 of 3 frames', hint: null },
});

function stubApi() {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return jsonResponse(202, { data: connectionTest() });
    if (url.includes(`/connection-tests/${IDS.otherTest}`)) return jsonResponse(200, { data: previous });
    if (url.includes(`/connection-tests/${IDS.test}`)) return jsonResponse(200, { data: connectionTest() });
    return jsonResponse(200, { data: [previous] });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('DeviceConnection', () => {
  it('shows saved settings, the summary and recent tests', async () => {
    const fetchMock = stubApi();
    renderWithProviders(<DeviceConnection device={rtuDevice} canTest />);
    expect(screen.getByText('Modbus RTU · /dev/ttyUSB0 · 19200 8E1 · slave 3')).toBeInTheDocument();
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
    expect(await within(dialog).findByText('Waiting for gateway GW-01 to accept the test')).toBeInTheDocument();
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
});
