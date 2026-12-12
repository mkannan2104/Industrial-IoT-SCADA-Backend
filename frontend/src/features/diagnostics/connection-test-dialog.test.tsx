import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionTestDto, StartConnectionTestInput } from '@industrix/contracts';
import { IDS, connectionTest, rtuDevice, step } from '@/test/fixtures';
import { jsonResponse, renderWithProviders } from '@/test/render';

/** Stand-in for the socket client: tests emit `connection-test:update` events directly. */
const fake = vi.hoisted(() => {
  const handlers = new Map<string, Set<(e: unknown) => void>>();
  const rooms: string[] = [];
  return {
    rooms,
    emit(event: string, payload: unknown) {
      for (const h of handlers.get(event) ?? []) h(payload);
    },
    realtime: {
      on: (event: string, h: (e: unknown) => void) => {
        if (!handlers.has(event)) handlers.set(event, new Set());
        handlers.get(event)!.add(h);
        return () => handlers.get(event)!.delete(h);
      },
      subscribePlant: (id: string) => {
        rooms.push(id);
        return () => undefined;
      },
      onStatus: () => () => undefined,
      getStatus: () => 'connected',
    },
  };
});
vi.mock('@/lib/realtime-client', () => ({ realtime: fake.realtime }));

const { ConnectionTestDialog } = await import('./connection-test-dialog');
const { useConnectionTestRunner } = await import('./use-connection-test');

type Runner = ReturnType<typeof useConnectionTestRunner>;

function Harness({ onRunner }: { onRunner: (r: Runner) => void }) {
  const runner = useConnectionTestRunner();
  onRunner(runner);
  return (
    <ConnectionTestDialog
      open
      onOpenChange={vi.fn()}
      runner={runner}
      context={{ protocol: 'MODBUS_RTU', config: rtuDevice.protocolConfig, device: 'EM-01' }}
    />
  );
}

/** Serves GET /connection-tests/:id from `runs` and POST from `post`. */
function stubApi(runs: Record<string, ConnectionTestDto>, post?: () => Response) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return post ? post() : jsonResponse(202, { data: connectionTest() });
    const id = url.split('/').pop()!.split('?')[0]!;
    return runs[id] ? jsonResponse(200, { data: runs[id] }) : jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderDialog() {
  let runner!: Runner;
  renderWithProviders(<Harness onRunner={(r) => (runner = r)} />);
  return { get runner() { return runner; } };
}

const request: StartConnectionTestInput = { deviceId: IDS.device };

afterEach(() => vi.unstubAllGlobals());

describe('ConnectionTestDialog states', () => {
  it('shows the waiting state with elapsed time and deadline while PENDING', async () => {
    stubApi({ [IDS.test]: connectionTest() });
    const h = renderDialog();
    act(() => h.runner.show(IDS.test, request));
    expect(await screen.findByText('Waiting for the agent of EM-01 to accept the test')).toBeInTheDocument();
    expect(screen.getByText(/Elapsed .* deadline/)).toBeInTheDocument();
    expect(screen.getByText('/dev/ttyUSB0 · 19200 8E1 · slave 3')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run again' })).not.toBeInTheDocument();
    expect(fake.rooms).toContain(IDS.plant);
  });

  it('lists steps live while RUNNING', async () => {
    stubApi({
      [IDS.test]: connectionTest({
        status: 'RUNNING',
        acceptedAt: '2026-12-10T10:00:01Z',
        steps: [step('config.validate', 'passed', 'Validate settings', null, 1), step('serial.open', 'passed', 'Open serial port', '/dev/ttyUSB0', 4), step('serial.configure', 'running', 'Configure line', '19200 8E1')],
      }),
    });
    const h = renderDialog();
    act(() => h.runner.show(IDS.test, request));
    expect(await screen.findByText('Running on the agent of EM-01')).toBeInTheDocument();
    const steps = within(screen.getByRole('list', { name: 'Test steps' })).getAllByRole('listitem');
    expect(steps.map((s) => s.getAttribute('data-status'))).toEqual(['passed', 'passed', 'running']);
    expect(steps[2]).toHaveTextContent('Running: Configure line19200 8E1');
    expect(steps[1]).toHaveTextContent('4 ms');
  });

  it('shows the summary and metrics when SUCCEEDED', async () => {
    stubApi({
      [IDS.test]: connectionTest({ status: 'SUCCEEDED', summary: 'Slave 3 answered FC03', metrics: { latencyMs: 12 }, finishedAt: '2026-12-10T10:00:02Z', steps: [step('rs485.poll', 'passed', 'Poll slave 3')] }),
    });
    const h = renderDialog();
    act(() => h.runner.show(IDS.test, request));
    expect(await screen.findByText('Connection OK')).toBeInTheDocument();
    expect(screen.getByText('Slave 3 answered FC03')).toBeInTheDocument();
    expect(screen.getByText('Latency')).toBeInTheDocument();
    expect(screen.getByText('12 ms')).toBeInTheDocument();
    expect(screen.getByText('2.0 s')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run again' })).toBeInTheDocument();
  });

  it('shows the error code, agent hint and troubleshooting guidance when FAILED', async () => {
    stubApi({
      [IDS.test]: connectionTest({
        status: 'FAILED',
        finishedAt: '2026-12-10T10:00:03Z',
        error: { code: 'RS485_NO_RESPONSE', message: 'No response from slave 3 within 1000 ms', hint: 'Check bus wiring' },
        steps: [step('rs485.poll', 'failed', 'Poll slave 3', 'no response')],
      }),
    });
    const h = renderDialog();
    act(() => h.runner.show(IDS.test, request));
    expect(await screen.findByText('Connection failed')).toBeInTheDocument();
    expect(screen.getByText('RS485_NO_RESPONSE')).toBeInTheDocument();
    expect(screen.getByText('No response from slave 3 within 1000 ms')).toBeInTheDocument();
    expect(screen.getByText('Check bus wiring')).toBeInTheDocument();
    expect(screen.getByText(/A\/B \(D\+\/D−\) wiring polarity/)).toBeInTheDocument();
    expect(screen.getByText(/120 Ω termination/)).toBeInTheDocument();
  });

  it('renders unknown failure codes with the agent message only', async () => {
    stubApi({ [IDS.test]: connectionTest({ status: 'FAILED', finishedAt: '2026-12-10T10:00:03Z', error: { code: 'VENDOR_X_FAULT', message: 'Vendor fault 7', hint: null } }) });
    const h = renderDialog();
    act(() => h.runner.show(IDS.test, request));
    expect(await screen.findByText('VENDOR_X_FAULT')).toBeInTheDocument();
    expect(screen.getByText('Vendor fault 7')).toBeInTheDocument();
    expect(screen.queryByText('What to check')).not.toBeInTheDocument();
  });

  it('explains a TIMED_OUT run that the device agent never acknowledged', async () => {
    stubApi({
      [IDS.test]: connectionTest({ status: 'TIMED_OUT', finishedAt: '2026-12-10T10:00:30Z', error: { code: 'DEVICE_NO_ACK', message: 'Device agent did not acknowledge the test', hint: null } }),
    });
    const h = renderDialog();
    act(() => h.runner.show(IDS.test, request));
    expect(await screen.findByText('No answer from the device agent')).toBeInTheDocument();
    expect(screen.getByText(/did not acknowledge the request before the deadline/)).toBeInTheDocument();
    expect(screen.getByText(/agent may not support connection tests/)).toBeInTheDocument();
  });
});

describe('ConnectionTestDialog live updates', () => {
  it('applies socket updates for its run only and never goes backwards', async () => {
    const running = connectionTest({ status: 'RUNNING', acceptedAt: '2026-12-10T10:00:01Z', steps: [step('config.validate', 'passed', 'Validate settings')] });
    stubApi({ [IDS.test]: running });
    const h = renderDialog();
    act(() => h.runner.show(IDS.test, request));
    expect(await screen.findByText('Running on the agent of EM-01')).toBeInTheDocument();

    act(() => fake.emit('connection-test:update', connectionTest({ id: IDS.otherTest, status: 'FAILED', error: { code: 'X_Y', message: 'other run', hint: null } })));
    expect(screen.queryByText('other run')).not.toBeInTheDocument();

    act(() => fake.emit('connection-test:update', connectionTest()));
    expect(screen.getByText('Running on the agent of EM-01')).toBeInTheDocument();

    const more = { ...running, steps: [...running.steps, step('serial.open', 'running', 'Open serial port')] };
    act(() => fake.emit('connection-test:update', more));
    expect(await screen.findByText('Open serial port')).toBeInTheDocument();

    const done = connectionTest({ status: 'SUCCEEDED', summary: 'Slave 3 answered', finishedAt: '2026-12-10T10:00:02Z', steps: [running.steps[0]!, step('serial.open', 'passed', 'Open serial port')] });
    act(() => fake.emit('connection-test:update', done));
    expect(await screen.findByText('Connection OK')).toBeInTheDocument();

    act(() => fake.emit('connection-test:update', more));
    expect(screen.getByText('Connection OK')).toBeInTheDocument();
    expect(screen.queryByText('Running on the agent of EM-01')).not.toBeInTheDocument();
  });
});

describe('ConnectionTestDialog start errors', () => {
  it('explains that the device agent must be online', async () => {
    stubApi({}, () => jsonResponse(409, { error: { code: 'DEVICE_OFFLINE', message: 'Device is offline' } }));
    const h = renderDialog();
    act(() => h.runner.run(request));
    expect(await screen.findByText('Device is offline')).toBeInTheDocument();
    expect(screen.getByText(/Start the device agent with the credentials shown when the device was created/)).toBeInTheDocument();
    expect(screen.getByText(/Connection tests run through the device's agent, so it must be online/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run again' })).toBeInTheDocument();
  });

  it('offers to show the test that is already running', async () => {
    const fetchMock = stubApi(
      { [IDS.otherTest]: connectionTest({ id: IDS.otherTest, status: 'RUNNING', acceptedAt: '2026-12-10T10:00:01Z' }) },
      () => jsonResponse(409, { error: { code: 'TEST_IN_PROGRESS', message: 'A test is running', details: { testId: IDS.otherTest } } }),
    );
    const h = renderDialog();
    act(() => h.runner.run(request));
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Show running test' }));
    expect(await screen.findByText('Running on the agent of EM-01')).toBeInTheDocument();
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith(`/connection-tests/${IDS.otherTest}`))).toBe(true));
  });

  it('lists rejected settings with their field labels', async () => {
    stubApi({}, () => jsonResponse(400, { error: { code: 'VALIDATION_FAILED', message: 'Invalid', details: [{ path: 'protocolConfig.baudRate', message: 'Select a supported baud rate' }] } }));
    const h = renderDialog();
    act(() => h.runner.run(request));
    expect(await screen.findByText('Settings rejected')).toBeInTheDocument();
    expect(screen.getByText('Baud rate:')).toBeInTheDocument();
    expect(screen.getByText(/Select a supported baud rate/)).toBeInTheDocument();
  });
});

describe('ConnectionTestDialog protocol notes', () => {
  it('shows an Ethernet test like a Modbus TCP register read, without a TCP-only note', async () => {
    const ethernet = connectionTest({ protocol: 'ETHERNET', config: { host: '10.0.0.7', port: 9000, unitId: 1, timeoutMs: 1000 }, target: 'Holding register 0' });
    stubApi({ [IDS.test]: ethernet });
    const h = renderDialog();
    act(() => h.runner.show(IDS.test, request));
    expect(await screen.findByText('Ethernet (Modbus over TCP/IP)')).toBeInTheDocument();
    expect(screen.getByText('Holding register 0')).toBeInTheDocument();
    expect(screen.queryByText(/only verifies that a TCP connection/)).not.toBeInTheDocument();
  });

  it('maps the DEVICE_BUSY failure code to guidance', async () => {
    stubApi({ [IDS.test]: connectionTest({ status: 'FAILED', finishedAt: '2026-12-10T10:00:03Z', error: { code: 'DEVICE_BUSY', message: 'Busy', hint: null } }) });
    const h = renderDialog();
    act(() => h.runner.show(IDS.test, request));
    expect(await screen.findByText(/Wait for it to finish, then run again/)).toBeInTheDocument();
  });
});
