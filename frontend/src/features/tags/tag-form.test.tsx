import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TagDto } from '@industrix/contracts';
import { jsonResponse, renderWithProviders } from '@/test/render';
import { TagFormModal } from './tag-form';

const tag: TagDto = {
  id: '6f1f7a52-6a1e-4f0c-9a43-0b1b0f6a1c01',
  key: 'voltage',
  name: 'Voltage',
  description: null,
  dataType: 'FLOAT',
  unit: 'V',
  pollingIntervalMs: 1000,
  decimals: 1,
  rangeMin: 0,
  rangeMax: 500,
  alarmLow: null,
  warnLow: null,
  warnHigh: null,
  alarmHigh: null,
  isActive: true,
  staleAfterMs: 15000,
  device: { id: '2b0c1e7e-5f7c-4d3a-8f0e-7d5b1a2c3d4e', code: 'EM-01', name: 'Meter' },
  gateway: { id: '3c1d2e8f-6a8d-4e4b-9f1f-8e6c2b3d4e5f', code: 'GW-01' },
  plant: { id: '4d2e3f90-7b9e-4f5c-8a20-9f7d3c4e5f60', code: 'PLANT-A', name: 'Plant A' },
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

afterEach(() => vi.unstubAllGlobals());

async function setField(label: string, value: string) {
  const user = userEvent.setup();
  const input = screen.getByLabelText(label);
  await user.clear(input);
  if (value) await user.type(input, value);
}

describe('TagFormModal thresholds', () => {
  it('reports out-of-order thresholds from the shared validation without calling the API', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    renderWithProviders(<TagFormModal open onOpenChange={vi.fn()} tag={tag} />);

    await setField('Warning low (L)', '300');
    await setField('Warning high (H)', '200');
    await setField('Alarm high (HH)', '600');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Must be greater than warnLow')).toBeInTheDocument();
    expect(screen.getByText('Must be within the engineering range')).toBeInTheDocument();
    expect(screen.getByLabelText('Warning high (H)')).toHaveAttribute('aria-invalid', 'true');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a range whose maximum is not above its minimum', async () => {
    vi.stubGlobal('fetch', vi.fn());
    renderWithProviders(<TagFormModal open onOpenChange={vi.fn()} tag={tag} />);
    await setField('Range max', '0');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Range maximum must be greater than range minimum')).toBeInTheDocument();
  });

  it('sends a PATCH with cleared fields as null when the thresholds are valid', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, { data: { ...tag, warnLow: 200, warnHigh: 250 } }));
    vi.stubGlobal('fetch', fetchMock);
    const onOpenChange = vi.fn();
    renderWithProviders(<TagFormModal open onOpenChange={onOpenChange} tag={tag} />);
    await setField('Warning low (L)', '200');
    await setField('Warning high (H)', '250');
    await setField('Unit', '');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/tags/${tag.id}`);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toMatchObject({ warnLow: 200, warnHigh: 250, unit: null, alarmLow: null, rangeMin: 0, rangeMax: 500 });
  });

  it('maps server-side field issues onto the form', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(400, { error: { code: 'VALIDATION_FAILED', message: 'Invalid', details: [{ path: 'alarmHigh', message: 'Must be at least warnHigh' }] } })));
    renderWithProviders(<TagFormModal open onOpenChange={vi.fn()} tag={tag} />);
    await setField('Alarm high (HH)', '100');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Must be at least warnHigh')).toBeInTheDocument();
  });
});
