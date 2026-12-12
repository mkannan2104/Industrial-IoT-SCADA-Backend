import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDS, gatewayConfig, rtuDevice } from '@/test/fixtures';
import { jsonResponse, renderWithProviders } from '@/test/render';
import { GatewayConfigCard } from './gateway-config-card';

afterEach(() => vi.unstubAllGlobals());

function stubApi(config = gatewayConfig()) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.startsWith(`/api/v1/gateways/${IDS.gateway}/config`)) return jsonResponse(200, { data: config });
    if (url.startsWith('/api/v1/devices')) return jsonResponse(200, { data: [rtuDevice], meta: { page: 1, pageSize: 100, total: 1, totalPages: 1 } });
    return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const configCalls = (fetchMock: ReturnType<typeof stubApi>) => (fetchMock.mock.calls as unknown as [string][]).filter(([u]) => u.includes('/config'));

describe('GatewayConfigCard', () => {
  it('summarises the configuration and lists what the gateway skips', async () => {
    stubApi();
    renderWithProviders(<GatewayConfigCard gatewayId={IDS.gateway} />);
    expect(screen.getByText('Gateways download this configuration and are notified over MQTT when it changes.')).toBeInTheDocument();
    expect(await screen.findByText('3f9a1c7e5b2d')).toBeInTheDocument();
    expect(screen.getByText('Devices').nextElementSibling).toHaveTextContent('2');
    expect(screen.getByText('Tags').nextElementSibling).toHaveTextContent('3');

    expect(screen.getByText('2 items are skipped by the gateway')).toBeInTheDocument();
    const items = within(screen.getByRole('list', { name: 'Configuration warnings' })).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'Tag current on EM-01: not mapped — the gateway skips this tag',
      'Device PLC-01: settings incomplete — the gateway skips this device',
    ]);
    // Devices known to the console link to their page.
    expect(await within(items[0]!).findByRole('link', { name: 'Tag current on EM-01' })).toHaveAttribute('href', `/devices/${IDS.device}`);
    expect(within(items[1]!).queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows no warnings when everything is mapped and refetches on demand', async () => {
    const fetchMock = stubApi(gatewayConfig({ devices: [gatewayConfig().devices[0]!].map((d) => ({ ...d, tags: d.tags.filter((t) => t.source !== null) })) }));
    renderWithProviders(<GatewayConfigCard gatewayId={IDS.gateway} />);
    expect(await screen.findByText('3f9a1c7e5b2d')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Configuration warnings' })).not.toBeInTheDocument();
    expect(configCalls(fetchMock)).toHaveLength(1);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(configCalls(fetchMock)).toHaveLength(2));
  });
});
