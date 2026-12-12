# MQTT interface specification (v1)

This is the contract between devices and the INDUSTRIX platform. The source of truth is
[`packages/contracts/src/mqtt.ts`](../packages/contracts/src/mqtt.ts). There is no gateway entity: **every device is
its own MQTT client**. The software that talks to the equipment and publishes for it is called the device's *agent*
(it can run on the device itself or on a small computer next to it). Agents only **publish** data; the platform never
sends commands to field equipment (monitoring only, see [SECURITY.md](../SECURITY.md)).

## Broker and identity

| Item | Value |
|---|---|
| Broker | Eclipse Mosquitto 2.1 with the dynamic-security plugin, `allow_anonymous false` |
| Port | 1883 (bound to `127.0.0.1` in the Compose file; put TLS 8883 in front for real deployments) |
| Username | the device **code**, e.g. `EM-001` (globally unique) |
| Password | issued once when the device is created or its credentials are rotated (`POST /api/v1/devices`, `POST /api/v1/devices/:id/rotate-credentials`). Only a SHA-256 hash is stored by the platform; Mosquitto keeps its own PBKDF2 hash. |
| Client ID | free, but must be unique per connection (`{deviceCode}-…` recommended) |
| ACL | role `industrix-device-{code}`: publish to `industrix/v1/{plantCode}/{deviceCode}/#` **except** its own `diagnostics/request` and `config` topics; subscribe **only** to those two (`industrix/v1/{plantCode}/{deviceCode}/diagnostics/request` and `…/config`). Everything else is denied by the broker. |
| Deactivation / rotation | Deactivating a device disables its broker client; rotating its credentials replaces the password. Both disconnect an open session immediately, and the old password is refused from then on. |
| Limits | max packet 128 KiB (broker), max payload 64 KiB (platform), max 500 readings per message |

## Topics

`{plant}` and `{device}` are the entity **codes** (`A-Z`, `0-9`, `-`, `_`; case-sensitive).

| Topic | QoS | Retain | Purpose |
|---|---|---|---|
| `industrix/v1/{plant}/{device}/telemetry` | 1 | no | Readings of the device |
| `industrix/v1/{plant}/{device}/heartbeat` | 1 | no | Device liveness, uptime and firmware |
| `industrix/v1/{plant}/{device}/status` | 1 | **yes** | `online` on connect; `offline` as Last Will and on graceful shutdown |
| `industrix/v1/{plant}/{device}/diagnostics/request` | 1 | no | **Platform → device**: connection-test request (the agent subscribes) |
| `industrix/v1/{plant}/{device}/diagnostics/response` | 1 | no | Device → platform: connection-test progress and result |
| `industrix/v1/{plant}/{device}/config` | 1 | **yes** | **Platform → device**: configuration notice `{ version, changedAt }` (the agent subscribes) |

The platform subscribes to `industrix/v1/+/+/telemetry`, `industrix/v1/+/+/heartbeat`,
`industrix/v1/+/+/status` and `industrix/v1/+/+/diagnostics/response` with QoS 1. Any other topic under the root is rejected as `INVALID_TOPIC`.

## Payloads

All payloads are UTF-8 JSON. Timestamps are ISO-8601 **with offset** (`2026-12-10T08:00:00.000Z`).

### Telemetry

```json
{
  "messageId": "0b8f3f9e-4d1c-4f53-9d38-1c1f7c8a9e10",
  "ts": "2026-12-10T08:00:00.000Z",
  "readings": [
    { "tag": "voltage", "value": 231.4 },
    { "tag": "current", "value": 42.5, "quality": "GOOD" },
    { "tag": "temperature", "value": 38.1, "ts": "2026-12-10T07:59:59.500Z" }
  ]
}
```

| Field | Required | Notes |
|---|---|---|
| `messageId` | no | ≤ 64 chars, logged for traceability. Idempotency does **not** depend on it. |
| `ts` | yes | Default sample time for readings without their own `ts` |
| `readings[].tag` | yes | Tag **key** as configured on the device |
| `readings[].value` | yes | number, or boolean for `BOOLEAN` tags (stored as 1/0) |
| `readings[].quality` | no | `GOOD` (default), `UNCERTAIN`, `BAD` |
| `readings[].ts` | no | Per-reading sample time |

### Heartbeat

```json
{ "ts": "2026-12-10T08:00:00.000Z", "uptimeSeconds": 3600, "firmwareVersion": "1.4.2" }
```

A heartbeat marks the device `ONLINE`. `uptimeSeconds` and `firmwareVersion` are stored on the device (`reported`
metadata).

### Status (Last Will)

```json
{ "state": "offline", "ts": "2026-12-10T08:00:00.000Z" }
```

Register `{"state":"offline"}` as the **Last Will** (QoS 1, retained) and publish `{"state":"online"}` (retained)
right after connecting. `offline` marks the device `OFFLINE` immediately instead of waiting for
the timeout. A **retained** `online` is ignored, because it may be arbitrarily old; only a live announcement counts
as activity. An `offline` status (live or retained) takes an `ONLINE` device offline; the next telemetry or heartbeat
brings it back.

### Tag sources

A tag's `source` tells the device's agent where to read the value. It is validated against the device
protocol and the tag's data type (the same rules run in the console and the API, so both give identical messages):

| Protocol | Source fields |
|---|---|
| `MODBUS_TCP`, `ETHERNET`, `MODBUS_RTU` (RS-485), `RS232` | `registerType` (`holding` FC03, `input` FC04, `coil` FC01, `discrete` FC02), `address` 0–65535 (**0-based protocol address**: the "40001" convention is address 0), `format` (`int16`, `uint16`, `int32`, `uint32`, `float32`, `bool`; default `bool` for coils/discrete inputs, `uint16` otherwise), `wordOrder` (`big`: high word first, `little`: low word first; 32-bit values only), `bit` 0–15 (bool read from a register), `scale` (default 1, not 0) and `offset` (default 0): `value = raw × scale + offset` |
| `OPC_UA` | `nodeId`, e.g. `ns=2;s=Line1.Temperature` or `ns=3;i=1001` |
| `MQTT` | optional `field`: dot path in the device's own message (the tag key when absent) |

Rules: boolean tags need a coil, a discrete input or a register `bit` (format `bool`); float32 needs a float tag;
fractional scale/offset needs a float tag; a 32-bit value must fit before register 65535.

### Device configuration

An agent learns what to poll in two steps: it subscribes to its retained config notice, and when the notice's
`version` differs from the configuration it runs, it downloads `GET /api/v1/device-config` with the device's own
credentials (HTTP Basic: device code and secret). The response holds the device's protocol and settings, whether it
is active, and its tags with their sources.

```json
{ "version": "9c1f…64 hex chars", "changedAt": "2026-12-12T09:00:00.000Z" }
```

`version` is a hash of the content, so it changes only when something the agent uses changes (protocol settings,
tags, sources, polling intervals; only **active** tags are included). The platform publishes the notice (retained,
QoS 1) about 0.5 s after a change, once per device for bursts of changes, and re-checks all devices every 5 minutes
and after a restart. Incomplete settings give `protocolConfig: null`, and a tag without a source has `source: null`;
the agent must skip those and may report them. `isActive: false` means the agent must stop polling.

### Connection tests (diagnostics)

A connection test checks, **from the device's agent**, that the equipment is reachable with its saved settings — the
platform itself cannot reach a serial line or the plant LAN. Only saved devices can be tested. Tests are **read-only**.

Request (platform → device agent):

```json
{
  "requestId": "6f1c…-uuid",
  "issuedAt": "2026-12-10T08:00:00.000Z",
  "expiresAt": "2026-12-10T08:00:45.000Z",
  "device": "EM-001",
  "protocol": "MODBUS_RTU",
  "config": { "serialPort": "/dev/ttyUSB0", "baudRate": 19200, "dataBits": 8, "parity": "even", "stopBits": 1, "slaveId": 7, "timeoutMs": 1000 },
  "probe": { "modbus": { "functionCode": 3, "address": 0, "quantity": 1 }, "opcua": { "nodeId": "ns=0;i=2259" } }
}
```

`probe.modbus` supports
function codes 1–4; when the test reads a tag, `probe.tag` (`key`, `name`, `unit`) and the decoding settings
(`format`, `wordOrder`, `bit`, `scale`, `offset`) are included, and the agent should report the engineering value
in the step detail and summary (`voltage = 231.2 V (raw 2312)`), plus numeric `metrics.value`. `config` is the validated
`protocolConfig` with defaults applied:

| Protocol | Settings |
|---|---|
| `MODBUS_TCP` | `host` (IPv4 or host name), `port` (502), `unitId` 0–255 (1), `timeoutMs` (1000) |
| `MODBUS_RTU` (RS-485), `RS232` | `serialPort` (`/dev/tty…` or `COMn`), `baudRate` 1200–115200 (9600), `dataBits` 7/8 (8), `parity` none/even/odd (none), `stopBits` 1/2 (1), `slaveId` 1–247 (1), `timeoutMs` (1000) |
| `OPC_UA` | `endpointUrl` (`opc.tcp://host[:port][/path]`), `securityMode` None/Sign/SignAndEncrypt, `securityPolicy` (None when the mode is None), `authentication` anonymous/username, `username`, `timeoutMs` (5000). The password lives with the agent only. |
| `ETHERNET` | `host`, `port` (**required**), `unitId` 0–255 (1), `timeoutMs` (1000). Modbus registers over a TCP socket, tested like `MODBUS_TCP`. |
| `MQTT` | none (the device publishes through its own session) |

Events (device agent → platform), all with `requestId` and `ts`:

| `type` | Fields | Meaning |
|---|---|---|
| `accepted` | — | The agent started the test (PENDING → RUNNING) |
| `step` | `step: { key, label, status: running\|passed\|failed\|skipped, detail?, durationMs? }` | Progress; a step is updated in place by `key` (max 25 steps) |
| `result` | `ok`, `summary`, `error?: { code, message, hint? }`, `metrics?: { name: number }` | Final outcome; later events for the test are ignored |

Typical steps: Modbus RTU `serial.open` → `rs485.exchange` (TX/RX frames, retries) → `modbus.decode` (CRC, slave
address, exception); Modbus TCP `dns.resolve` → `tcp.connect` → `modbus.request` → `modbus.decode`; OPC UA
`dns.resolve` → `tcp.connect` → `opcua.hello` → `opcua.endpoints` → `opcua.session` → `opcua.read`.

Well-known error codes (`DIAGNOSTIC_ERROR_CODES` in the contracts; the console shows troubleshooting guidance for
them, other codes are shown verbatim): `SERIAL_PORT_NOT_FOUND`, `SERIAL_PORT_BUSY`, `SERIAL_PORT_ACCESS_DENIED`,
`SERIAL_CONFIG_FAILED`, `RS485_NO_RESPONSE`, `RS485_CRC_ERROR`, `RS485_WRONG_SLAVE`, `HOST_UNREACHABLE`,
`DNS_FAILURE`, `TCP_CONNECT_REFUSED`, `TCP_TIMEOUT`, `MODBUS_EXCEPTION`, `MODBUS_INVALID_RESPONSE`,
`OPCUA_HANDSHAKE_FAILED`, `OPCUA_SECURITY_MISMATCH`, `OPCUA_AUTH_FAILED`, `OPCUA_SERVER_NOT_RUNNING`,
`CONFIG_INVALID`, `PROTOCOL_UNSUPPORTED`, `REQUEST_EXPIRED`, `DEVICE_BUSY`.

Agent rules: start only before `expiresAt`; run one test at a time (answer `DEVICE_BUSY` otherwise); never write
to a device; always finish with a `result`. If no `result` arrives before `expiresAt`
(`CONNECTION_TEST_TIMEOUT_SECONDS`, default 45), the platform marks the test `TIMED_OUT` with `DEVICE_NO_ACK` (never
accepted) or `DEVICE_TIMEOUT` (accepted, no result). Events for an unknown request, or for another device's
request, are rejected as `UNKNOWN_REQUEST`.

## Delivery and processing semantics

* **At-least-once.** The platform uses a persistent MQTT v5 session (fixed client id, 24 h session expiry) and
  acknowledges (PUBACK) a message only **after** it was committed to the database. Messages published while the
  platform is down or restarting are queued by the broker (up to `max_queued_messages 10000`) and delivered later.
* **Idempotent writes.** Readings are keyed by `(tag, timestamp)`. A redelivered or duplicated message inserts
  nothing new and is counted as `duplicates`; the latest-value table only moves forward in time.
* **Backpressure.** Messages are processed one at a time per connection; the broker holds the rest.
* **Transient failures** (database unavailable, etc.) are retried with capped exponential backoff and are
  **not** acknowledged until they succeed, so nothing is lost.
* **Permanent failures** are acknowledged (so the broker does not redeliver forever), logged without payload
  secrets, and counted in `GET /api/v1/telemetry/ingestion-stats`.

### Whole-message rejections

| Code | Cause |
|---|---|
| `INVALID_TOPIC` | Topic does not match the patterns above |
| `PAYLOAD_TOO_LARGE` | Payload > 64 KiB |
| `INVALID_JSON` | Not parseable |
| `SCHEMA_VIOLATION` | JSON does not match the payload schema |
| `UNKNOWN_DEVICE`, `PLANT_MISMATCH` | Topic identity does not match a registered device in that plant |
| `INACTIVE_DEVICE`, `INACTIVE_PLANT` | Configuration does not allow the data |

### Per-reading rejections (rest of the message is stored)

| Code | Cause |
|---|---|
| `UNKNOWN_TAG`, `INACTIVE_TAG` | Tag key not configured or deactivated |
| `TYPE_MISMATCH` | e.g. boolean for a `FLOAT` tag, non-integer for `INTEGER` |
| `OUT_OF_RANGE` | Outside the tag's physical range `rangeMin…rangeMax` (warning/alarm limits do **not** reject) |
| `TIMESTAMP_TOO_OLD` | Older than `TELEMETRY_MAX_AGE_SECONDS` (default 7 days) |
| `TIMESTAMP_IN_FUTURE` | Later than now + `TELEMETRY_MAX_FUTURE_SKEW_SECONDS` (default 300 s) |
| `DUPLICATE_IN_MESSAGE` | Same tag and timestamp twice in one message |

## Device health

| Event | Effect |
|---|---|
| Telemetry | device `ONLINE` (`TELEMETRY`) |
| Heartbeat | device `ONLINE` |
| Status `online` / `offline` | device `ONLINE` / `OFFLINE` |
| No activity for the offline timeout | `OFFLINE` (`TIMEOUT`), checked every `HEALTH_SWEEP_INTERVAL_MS` |

The timeout is per device (`offlineTimeoutSeconds`), falling back to `DEVICE_OFFLINE_TIMEOUT_SECONDS`.
Every transition is stored in `connectivity_events` and pushed to dashboards (`device:status`).

## HTTP alternative

Devices that cannot keep an MQTT session can post the same payloads with HTTP Basic auth (device code and
password): `POST /api/v1/ingest/telemetry` (body = the telemetry payload; the device is identified by its
credentials) and `POST /api/v1/ingest/heartbeat`. Validation, idempotency and persistence are identical.
