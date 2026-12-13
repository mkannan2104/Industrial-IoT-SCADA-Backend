# Device agent

The platform never reaches into a plant. Every device is its own MQTT client, and the **agent** is the program that
talks to the equipment on its behalf: it reads the device's registers or OPC UA nodes **read-only**, publishes the
values over MQTT, reports that it is alive, and runs the connection tests started in the console. The source lives in
[`agent/`](../agent) (workspace `@industrix/agent`); the wire formats are in [MQTT.md](MQTT.md).

**One agent process = one device.** Run it on a machine that can reach the equipment: next to the serial line (RS-485,
RS-232) or anywhere on the plant network (Modbus TCP, Ethernet, OPC UA).

## How it works

1. Reads its settings from the environment (validated at start-up; errors list every problem, never the secret).
2. Downloads its configuration: `GET {INDUSTRIX_API_URL}/api/v1/device-config` with HTTP Basic (device code and secret).
   The configuration holds the protocol settings and the active tags with their sources. Network errors are retried
   with capped exponential backoff (1 s up to 60 s); a `401` is fatal and the agent exits with code 1.
3. Connects to the broker (MQTT 5, username = device code, password = secret, client id `{code}-agent-{random}`,
   Last Will `status: offline`, retained). After every (re)connect it subscribes to its `config` and
   `diagnostics/request` topics, publishes `status: online` (retained) and a heartbeat, then a heartbeat every
   `INDUSTRIX_HEARTBEAT_SECONDS` (uptime, `firmwareVersion` = agent version).
4. Polls the equipment (below) and publishes telemetry.
5. Keeps the configuration current: when a `config` notice carries a different `version`, it downloads the new
   configuration after a 750 ms debounce and swaps pollers (the old poller is stopped first, the new one started
   only from a completely downloaded configuration). It also re-checks every 5 minutes. A failed download keeps the
   running configuration.
6. On `SIGINT`/`SIGTERM` it stops polling, publishes `status: offline` (retained), closes the broker session, the
   sockets and the serial port, and exits 0.

MQTT-protocol devices publish by themselves, so the agent has nothing to poll: it logs that and exits 0 (before
connecting to the broker). A device that is deactivated (`isActive: false`), has incomplete protocol settings
(`protocolConfig: null`) or has no tag with a source is not polled; the reason is logged and the agent stays connected
and keeps its heartbeat so that the console can still reach it for tests.

## Settings

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `INDUSTRIX_API_URL` | yes | - | Platform base URL, e.g. `http://localhost:4000` (no path) |
| `INDUSTRIX_MQTT_URL` | yes | - | Broker URL: `mqtt://`, `mqtts://`, `ws://` or `wss://` |
| `INDUSTRIX_DEVICE_CODE` | yes | - | Device code from the console (also the MQTT user name) |
| `INDUSTRIX_DEVICE_SECRET` | yes | - | Device secret from the console (HTTP Basic password and MQTT password) |
| `INDUSTRIX_HEARTBEAT_SECONDS` | no | `30` | Heartbeat interval, 5 to 3600. Keep it below the device's offline timeout |
| `INDUSTRIX_LOG_LEVEL` | no | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` |
| `INDUSTRIX_OPCUA_PASSWORD` | no | - | OPC UA user password, only for devices configured with username authentication |

Empty variables count as unset. If a `.env` exists in the current directory or the repository root, its
`INDUSTRIX_*` entries are loaded (existing environment variables win). The secret is never logged, never put in a URL
and is redacted from log objects. The OPC UA password only ever comes from the environment (the console stores the
user name, never the password).

Exit codes: `0` normal shutdown or nothing to poll (MQTT device), `1` fatal (credentials rejected by the API or the
broker, unhandled error), `2` invalid environment.

## Credentials: from the console to the agent

1. In the console create the device, choose its protocol and complete the protocol settings
   and the tags with their sources (register type, address, format, scale/offset or OPC UA node ID).
2. The console shows the device **code** and a **secret** once. Copy both. If the secret is lost, rotate it on the
   device page; rotating disconnects a running agent and the old secret stops working.
3. Put them in the agent's environment (`INDUSTRIX_DEVICE_CODE`, `INDUSTRIX_DEVICE_SECRET`). The agent learns the plant
   code and everything else from the downloaded configuration.

## Run it

### With npm (from the repository root)

```bash
cp .env.example .env            # then fill in INDUSTRIX_DEVICE_CODE and INDUSTRIX_DEVICE_SECRET
npm install
npm run agent                   # builds @industrix/agent and starts it
```

For development: `npm run dev -w @industrix/agent` (runs the TypeScript sources with `tsx`). Tests, lint and type
checks run with the rest of the workspace (`npm test`, `npm run lint`, `npm run typecheck`).

### With Docker Compose

The `agent` service is under the profile `agent`, so a plain `docker compose up` does not start it:

```bash
# .env: INDUSTRIX_DEVICE_CODE=EM-001  INDUSTRIX_DEVICE_SECRET=...
docker compose --profile agent up -d --build agent
docker compose logs -f agent
```

Inside the Compose network the agent talks to `http://backend:4000` and `mqtt://mosquitto:1883`. Because the shared
`.env` holds host-side URLs (`localhost`) for running the agent with npm, the container does **not** read
`INDUSTRIX_API_URL` / `INDUSTRIX_MQTT_URL`; override its addresses with `AGENT_API_URL` / `AGENT_MQTT_URL` when the
platform runs elsewhere.

### With `docker run`

```bash
docker build -f agent/Dockerfile -t industrix-agent .
docker run -d --name agent-em001 --restart unless-stopped \
  -e INDUSTRIX_API_URL=https://industrix.example.com \
  -e INDUSTRIX_MQTT_URL=mqtts://mqtt.example.com:8883 \
  -e INDUSTRIX_DEVICE_CODE=EM-001 -e INDUSTRIX_DEVICE_SECRET=... \
  --device /dev/ttyUSB0 --group-add dialout \
  industrix-agent
```

The image is multi-stage, runs as the unprivileged `node` user (a member of `dialout`) and needs no root.

## Serial ports (RS-485 and RS-232)

* The "Serial port" in the device settings is the path **as seen by the agent**: `/dev/ttyUSB0`, `/dev/ttyS1`,
  `/dev/serial/by-id/...` or `COM3` on Windows. Prefer `/dev/serial/by-id/...`, which survives re-plugging.
* Linux needs permission on the device node: add the agent's user to the `dialout` group (`sudo usermod -aG dialout
  $USER`, then log in again), or in Docker pass `--device /dev/ttyUSB0 --group-add dialout` (Compose: the commented
  `devices:` / `group_add:` lines of the `agent` service).
* The port is opened with an exclusive lock: a second agent or a terminal program on the same adapter gives
  `SERIAL_PORT_BUSY`. Because one agent serves exactly one device, several slaves on the same RS-485 adapter cannot be
  served by separate agents at the same time; give each device its own adapter (or bus) for now.
* RS-485 adapters with automatic direction control work as they are; adapters that need RTS toggling are not
  supported.
* Docker Desktop on macOS/Windows cannot pass USB serial adapters into Linux containers. Run the agent with npm there,
  or on a Linux host.
* Line settings (baud rate, data bits, parity, stop bits) and slave address come from the device settings. The
  agent waits `timeoutMs` for each reply.

## What it reads

| Device protocol | Transport | Notes |
|---|---|---|
| `MODBUS_TCP`, `ETHERNET` | Modbus TCP framing (MBAP) over a TCP socket to `host:port`, `unitId` | `ETHERNET` has an explicit port, same register model |
| `MODBUS_RTU` (RS-485), `RS232` | Modbus RTU framing with CRC-16 over a serial port | `serialPort`, `baudRate`, `dataBits`, `parity`, `stopBits`, `slaveId`, `timeoutMs` |
| `OPC_UA` | OPC UA client (`node-opcua-client`), one Read per cycle for all tags of an interval | `endpointUrl`, `securityMode`, `securityPolicy`, `authentication`, `username`, `timeoutMs` |
| `MQTT` | not polled | the agent exits 0 with a message |

**Function codes: 1 (coils), 2 (discrete inputs), 3 (holding registers), 4 (input registers). Nothing else.**

Per tag source: `registerType` (`holding` FC03, `input` FC04, `coil` FC01, `discrete` FC02), 0-based `address`,
`format` (`int16`, `uint16`, `int32`, `uint32`, `float32`, `bool`), `wordOrder` (`big` = high word first, `little` =
low word first), `bit` (0-15 of a 16-bit register), `scale` and `offset`: `value = raw * scale + offset`. `BOOLEAN` tags
are published as `true`/`false`, `INTEGER` tags rounded, float32 values as the shortest decimal that is exactly the
same float32 (0.1, not 0.10000000149011612). Tags without a source and invalid sources are skipped with a warning.

Scheduling and requests:

* Tags with the same `pollingIntervalMs` are polled together, one loop per distinct interval.
* Adjacent or overlapping registers of the same type are read in one block, at most 125 registers (FC03/04) or 2000
  bits (FC01/02) per request. Gaps are never read, so no address nobody asked for is requested. If a block hits a
  Modbus exception, its tags are retried one by one so a single bad address does not hide its neighbours.
* One request is in flight per connection or serial line; polling loops, block reads and connection tests share the
  connection through a lock.
* A timeout on a TCP socket drops and re-opens the socket (the stream cannot be re-synchronised); a serial line stays
  open across timeouts and CRC errors and is re-opened only when it disappears. Reconnecting uses capped
  exponential backoff (1 s up to 30 s).

Telemetry: one message per polling cycle and interval group (split above 500 readings), QoS 1, `ts` as ISO-8601 UTC,
a `messageId` (UUID), per-reading `ts` (the sample time) and quality `GOOD`. Every payload is validated against the
platform's schema before it is published.

### Failure behaviour (no invented values)

When a tag cannot be read in a cycle **nothing is published for it**; the other tags of the cycle are published. The
agent counts failures per device and logs a warning for the first failure of a tag, whenever its error code changes,
and then at most once a minute per tag, plus one `read recovered` line. While the broker is unreachable the readings
are dropped (and counted) instead of queued without bound.

The heartbeat only proves that **the agent** is alive. The platform marks a device `ONLINE` on any telemetry or
heartbeat, and `OFFLINE` after the offline timeout without either. An agent whose equipment link is down still
sends heartbeats, so a broken field link shows up as missing readings and stale tag values (and in the agent's logs),
not as an offline device. Choose per-tag stale limits accordingly.

## Connection tests

The console's **Test connection** sends a read-only request to `diagnostics/request`; the agent answers on
`diagnostics/response`: `accepted`, `step` events (updated in place by key, with detail and duration) and exactly one
`result`.

| Protocol | Steps |
|---|---|
| Modbus TCP / Ethernet | `dns.resolve` > `tcp.connect` > `modbus.request` > `modbus.decode` |
| Modbus RTU | `serial.open` > `rs485.exchange` > `modbus.decode` |
| RS-232 | `serial.open` > `rs232.exchange` > `modbus.decode` |
| OPC UA | `dns.resolve` > `tcp.connect` > `opcua.session` > `opcua.read` |

Rules: a request after its `expiresAt` is refused (`REQUEST_EXPIRED`); only one test runs at a time (`DEVICE_BUSY`);
steps after a failure are reported `skipped`; the test always ends with a `result`. It uses the settings carried in the
request (the saved configuration), reads once (FC01-04 or an OPC UA Read) and never writes. While it runs, polling is
paused and the connection released, so the test never fights the poller over the serial port or the device's TCP
slot; polling resumes afterwards. For a tag probe the result reports the engineering value, e.g.
`voltage = 231.2 V (raw 2312) · 14 ms`, with `metrics.value` and `metrics.latencyMs`. The default OPC UA probe reads
`ServerStatus.State` and expects `Running`.

## Read-only guarantee

* The Modbus request builder accepts function codes 1-4 only and throws for everything else (unit-tested over all 256
  codes); no code path builds a write request.
* The OPC UA session interface the agent uses exposes `read` and `close`. There is no Write, no Call, no
  subscription creation.
* A static test fails the build if write function names or OPC UA write/method services appear in the production
  sources.
* Platform side: the broker ACL lets a device subscribe only to its `config` and `diagnostics/request` topics, and the
  platform never sends commands to field equipment.

## OPC UA notes

* Uses `node-opcua-client`. Security mode/policy and anonymous or username authentication follow the device settings.
* With `Sign` / `SignAndEncrypt` the agent creates a self-signed application certificate on first use in the PKI
  folder of the OS user running it (on Linux typically `~/.config/node-opcua-default-nodejs/PKI`, so keep the home directory of
  the container user persistent if you use secure modes). The server must **trust the agent's certificate**, and the
  agent must trust the server's: copy the server certificate into `PKI/trusted/certs` (or move it from
  `PKI/rejected`). An untrusted certificate is reported as `OPCUA_SECURITY_MISMATCH`.
* Only the Value attribute of the tag's node is read. Boolean tags accept booleans or numbers (non-zero is true); a
  string, array or non-finite value cannot be a reading and is reported as `OPCUA_READ_FAILED`.

## Troubleshooting by error code

The same codes appear in the console's connection test and in the agent logs (`code` field).

| Code | Meaning | What to check |
|---|---|---|
| `CONFIG_INVALID` | Protocol settings incomplete or invalid | Complete the device settings in the console |
| `PROTOCOL_UNSUPPORTED` | MQTT device, or unknown protocol | MQTT devices publish by themselves |
| `REQUEST_EXPIRED` | Test arrived after its deadline | Retry; check broker latency and the agent's clock |
| `DEVICE_BUSY` | Another test is running | Wait for it to finish |
| `SERIAL_PORT_NOT_FOUND` | Port path does not exist on the agent machine | Adapter plugged in? `ls /dev/tty*`; Docker needs `--device` |
| `SERIAL_PORT_BUSY` | Port locked by another process | Stop the other program or agent |
| `SERIAL_PORT_ACCESS_DENIED` | No permission | `dialout` group / `--group-add dialout` |
| `SERIAL_CONFIG_FAILED` | Driver rejected line settings | Baud rate, data bits, parity, stop bits |
| `SERIAL_OPEN_FAILED` | Port could not be opened for another reason | See the message (OS error) |
| `RS485_NO_RESPONSE` | No (complete) reply | A/B wiring, termination, baud/parity/stop bits, slave address |
| `RS485_CRC_ERROR` | Corrupted frames | Cable, shielding, termination, matching line settings |
| `RS485_WRONG_SLAVE` | Another slave answered | Slave address; duplicate addresses on the bus |
| `DNS_FAILURE` | Host name does not resolve | Use the IP address or fix DNS |
| `HOST_UNREACHABLE` | No route, host down, link lost | Address, VLAN, firewall |
| `TCP_CONNECT_REFUSED` | Nothing listens on the port | Port, service enabled, connection limit of the device |
| `TCP_TIMEOUT` | Connect or reply timed out | Address, firewall, raise `timeoutMs` for slow devices |
| `MODBUS_EXCEPTION` | Device rejected the request | Register type, address and quantity against the register map (exception code in the message) |
| `MODBUS_INVALID_RESPONSE` | Reply is not valid Modbus | Unit ID, port; is it really Modbus? |
| `OPCUA_HANDSHAKE_FAILED` | No OPC UA handshake | Endpoint URL, server running |
| `OPCUA_SECURITY_MISMATCH` | Security not offered or certificate untrusted | Mode/policy; trust the certificates both ways |
| `OPCUA_AUTH_FAILED` | Credentials rejected | User name in the settings, password in `INDUSTRIX_OPCUA_PASSWORD` |
| `OPCUA_SERVER_NOT_RUNNING` | Server state is not Running | The server itself |
| `OPCUA_READ_FAILED` | A node could not be read or is not a scalar | Node ID, access rights, data type |

Start-up problems: `The platform rejected the device credentials (HTTP 401)` means a wrong code or secret, or a
deactivated device (rotate or reactivate in the console); `Cannot reach the platform API` is retried until it
succeeds; `MQTT broker refused the credentials` means the broker user is gone (device deactivated or the secret was
rotated). Use `INDUSTRIX_LOG_LEVEL=debug` for link-level detail.

## Not covered

The Modbus RTU path is verified with a fake serial transport (CRC, slave, timeout, exceptions, reconnect) and the real
`serialport` binding loads, but it has not been exercised against physical RS-485/RS-232 hardware. Modbus TCP was
verified against an in-process server; OPC UA against a local `node-opcua` demo server (anonymous, username/password,
bad password, untrusted-certificate handling), not against vendor PLCs.
