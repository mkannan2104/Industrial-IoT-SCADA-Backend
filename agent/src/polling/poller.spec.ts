import { telemetryPayloadSchema, topics } from '@industrix/contracts';
import { modbusTagSourceSchema } from '@industrix/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { systemClock } from '../clock.js';
import { silentLogger } from '../logger.js';
import { ModbusConnection } from '../modbus/connection.js';
import { TcpLink } from '../modbus/link.js';
import { ModbusTagReader, type ModbusPollTag } from '../modbus/reader.js';
import { FakeModbusServer } from '../testing/fake-modbus-server.js';
import { FakeMqtt } from '../testing/fake-mqtt.js';
import { waitFor } from '../testing/fixtures.js';
import { TelemetryPublisher } from '../telemetry-publisher.js';
import { DevicePoller } from './poller.js';

function tag(key: string, interval: number, src: Record<string, string | number | boolean>, dataType: ModbusPollTag['dataType'] = 'FLOAT'): ModbusPollTag {
  return { key, dataType, pollingIntervalMs: interval, source: modbusTagSourceSchema.parse(src) };
}

describe('DevicePoller end to end (fake Modbus TCP server, fake MQTT)', () => {
  const server = new FakeModbusServer();
  const mqtt = new FakeMqtt();
  let reader: ModbusTagReader;
  let poller: DevicePoller<ModbusPollTag>;

  function build(tags: ModbusPollTag[]): void {
    const connection = new ModbusConnection({
      label: 'fake',
      createLink: () => new TcpLink({ host: '127.0.0.1', port: server.port, connectTimeoutMs: 1000 }),
      framing: 'tcp',
      unitId: 1,
      timeoutMs: 1000,
      clock: systemClock,
      logger: silentLogger(),
      reconnectBaseMs: 10,
      reconnectMaxMs: 20,
    });
    reader = new ModbusTagReader(connection);
    const sink = new TelemetryPublisher({ mqtt, topic: topics.telemetry('PLANT-1', 'EM-001'), clock: systemClock, logger: silentLogger() });
    poller = new DevicePoller({ tags, reader, sink, clock: systemClock, logger: silentLogger() });
  }

  const telemetry = () => mqtt.on('/telemetry').map((p) => telemetryPayloadSchema.parse(JSON.parse(p.payload)));

  beforeEach(async () => {
    mqtt.published.length = 0;
    mqtt.connected = true;
    server.requests.length = 0;
    server.silent = false;
    server.holding.clear();
    server.badAddresses.clear();
    await server.start();
  });

  afterEach(async () => {
    await poller.stop();
    await server.stop();
  });

  it('publishes one schema-valid telemetry message per cycle with decoded values', async () => {
    server.holding.set(0, 2312).set(1, 5);
    build([tag('voltage', 1000, { registerType: 'holding', address: 0, scale: 0.1 }), tag('count', 1000, { registerType: 'holding', address: 1 }, 'INTEGER')]);
    await poller.runCycle(1000);
    const messages = telemetry();
    expect(messages).toHaveLength(1);
    expect(mqtt.published[0]).toMatchObject({ qos: 1, topic: 'industrix/v1/PLANT-1/EM-001/telemetry' });
    expect(messages[0]?.readings.map((r) => [r.tag, r.value, r.quality])).toEqual([
      ['voltage', 231.2, 'GOOD'],
      ['count', 5, 'GOOD'],
    ]);
    expect(messages[0]?.messageId).toBeTruthy();
    expect(poller.failureCount).toBe(0);
  });

  it('publishes booleans as true/false', async () => {
    server.coils.set(3, true);
    build([tag('running', 1000, { registerType: 'coil', address: 3 }, 'BOOLEAN')]);
    await poller.runCycle(1000);
    expect(telemetry()[0]?.readings[0]).toMatchObject({ tag: 'running', value: true });
  });

  it('groups tags by interval and polls each group on its own schedule', async () => {
    server.holding.set(0, 1).set(10, 2);
    build([tag('fast', 30, { registerType: 'holding', address: 0 }), tag('slow', 120, { registerType: 'holding', address: 10 })]);
    expect(poller.intervals).toEqual([30, 120]);
    poller.start();
    await waitFor(() => telemetry().length >= 6);
    const perTag = (key: string) => telemetry().filter((m) => m.readings.some((r) => r.tag === key)).length;
    expect(perTag('fast')).toBeGreaterThan(perTag('slow'));
    expect(telemetry().every((m) => m.readings.length === 1)).toBe(true);
  });

  it('publishes nothing for a failed tag, counts failures and keeps the other tags', async () => {
    server.holding.set(0, 9);
    server.badAddresses.add(5);
    build([tag('good', 1000, { registerType: 'holding', address: 0 }), tag('bad', 1000, { registerType: 'holding', address: 5 })]);
    await poller.runCycle(1000);
    expect(telemetry()[0]?.readings.map((r) => r.tag)).toEqual(['good']);
    expect(poller.failureCount).toBe(1);
    await poller.runCycle(1000);
    expect(poller.failureCount).toBe(2);
  });

  it('publishes no message at all when every tag fails (no invented values)', async () => {
    server.silent = true;
    build([tag('aa', 1000, { registerType: 'holding', address: 0 })]);
    await poller.runCycle(1000);
    expect(mqtt.published).toHaveLength(0);
    expect(poller.failureCount).toBe(1);
  });

  it('recovers by itself after the equipment link was down', async () => {
    server.holding.set(0, 4);
    build([tag('aa', 1000, { registerType: 'holding', address: 0 })]);
    await poller.runCycle(1000);
    const { port } = server;
    await server.stop();
    await poller.runCycle(1000);
    expect(poller.failureCount).toBeGreaterThan(0);
    await server.start(port);
    await new Promise((r) => setTimeout(r, 40));
    await poller.runCycle(1000);
    expect(telemetry()).toHaveLength(2);
  });

  it('pause releases the connection and stops polling until resume', async () => {
    server.holding.set(0, 4);
    build([tag('aa', 20, { registerType: 'holding', address: 0 })]);
    poller.start();
    await waitFor(() => telemetry().length >= 2);
    await poller.pause();
    const before = telemetry().length;
    const requestsBefore = server.requests.length;
    await new Promise((r) => setTimeout(r, 100));
    expect(telemetry().length).toBe(before);
    expect(server.requests.length).toBe(requestsBefore);
    poller.resume();
    await waitFor(() => telemetry().length > before);
  });
});
