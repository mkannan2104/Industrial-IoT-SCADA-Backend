import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDS, deviceConfig } from '@/test/fixtures';
import { jsonResponse, renderWithProviders } from '@/test/render';
import { DeviceConfigCard } from './device-config-card';

afterEach(() => vi.unstubAllGlobals());

function stubApi(config = deviceConfig()) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.startsWith(`/api/v1/devices/${IDS.device}/config`)) return jsonResponse(200, { data: config });
    return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const configCalls = (fetchMock: ReturnType<typeof stubApi>) => (fetchMock.mock.calls as unknown as [string][]).filter(([u]) => u.includes('/config'));

describe('DeviceConfigCard', () => {
  it('summarises the configuration, lists planned tags and what the agent skips', async () => {
    stubApi();
    renderWithProviders(<DeviceConfigCard deviceId={IDS.device} />);
    expect(screen.getByText("The device's agent downloads this configuration and is notified over MQTT when it changes.")).toBeInTheDocument();
    expect(await screen.findByText('3f9a1c7e5b2d')).toBeInTheDocument();
    expect(screen.getByText('Planned tags', { selector: 'dt' }).nextElementSibling).toHaveTextContent('1 of 2');
    expect(screen.getByText('Protocol').nextElementSibling).toHaveTextContent('RS-485 (Modbus RTU)');

    expect(screen.getByText('1 item needs attention')).toBeInTheDocument();
    const items = within(screen.getByRole('list', { name: 'Configuration warnings' })).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual(['tag current is not mapped — the agent skips it']);
    const table = screen.getByRole('table', { name: 'Planned tags' });
    expect(within(table).getByText('voltage')).toBeInTheDocument();
    expect(within(table).queryByText('current')).not.toBeInTheDocument();
  });

  it('warns about incomplete settings and a deactivated device', async () => {
    stubApi(deviceConfig({ protocolConfig: null, isActive: false }));
    renderWithProviders(<DeviceConfigCard deviceId={IDS.device} />);
    expect(await screen.findByText('3 items need attention')).toBeInTheDocument();
    const items = within(screen.getByRole('list', { name: 'Configuration warnings' })).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('the device is deactivated');
    expect(items[1]).toHaveTextContent('protocol settings incomplete');
  });

  it('shows no warnings when everything is mapped and refetches on demand', async () => {
    const base = deviceConfig();
    const fetchMock = stubApi(deviceConfig({ tags: base.tags.filter((t) => t.source !== null) }));
    renderWithProviders(<DeviceConfigCard deviceId={IDS.device} />);
    expect(await screen.findByText('3f9a1c7e5b2d')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Configuration warnings' })).not.toBeInTheDocument();
    expect(configCalls(fetchMock)).toHaveLength(1);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(configCalls(fetchMock)).toHaveLength(2));
  });
});
