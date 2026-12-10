# MQTT interface specification (v1)

This is the contract between edge gateways and the INDUSTRIX platform. The source of truth is
[`packages/contracts/src/mqtt.ts`](../packages/contracts/src/mqtt.ts). Gateways only **publish**; the platform
never sends commands to gateways or field devices (monitoring only, see [SECURITY.md](../SECURITY.md)).

## Broker and identity

| Item | Value |
|---|---|
| Broker | Eclipse Mosquitto 2.1 with the dynamic-security plugin, `allow_anonymous false` |
| Port | 1883 (bound to `127.0.0.1` in the Compose file; put TLS 8883 in front for real deployments) |
| Username | the gateway **code**, e.g. `GW-001` |
| Password | issued once when the gateway is registered or its credentials are rotated (`POST /api/v1/gateways`, `POST /api/v1/gateways/:id/rotate-credentials`). Only a SHA-256 hash is stored by the platform; Mosquitto keeps its own PBKDF2 hash. |
| Client ID | free, but must be unique per connection (`{gatewayCode}-…` recommended) |
| ACL | role `industrix-gateway-{code}`: **publish only** to `industrix/v1/{plantCode}/{gatewayCode}/#`. Subscribing and publishing anywhere else is denied by the broker. |
| Deactivation / rotation | Deactivating a gateway disables its broker client, which also disconnects an open session. Rotating credentials replaces the password; the old one is refused from the next connection attempt. |
| Limits | max packet 128 KiB (broker), max payload 64 KiB (platform), max 500 readings per message |

## Topics

`{plant}` and `{gateway}` and `{device}` are the entity **codes** (`A-Z`, `0-9`, `-`, `_`; case-sensitive).

| Topic | QoS | Retain | Purpose |
|---|---|---|---|
| `industrix/v1/{plant}/{gateway}/{device}/telemetry` | 1 | no | Readings of one device |
| `industrix/v1/{plant}/{gateway}/heartbeat` | 1 | no | Gateway liveness and field-bus link state |
| `industrix/v1/{plant}/{gateway}/status` | 1 | **yes** | `online` on connect; `offline` as Last Will and on graceful shutdown |

The platform subscribes to `industrix/v1/+/+/+/telemetry`, `industrix/v1/+/+/heartbeat` and
`industrix/v1/+/+/status` with QoS 1. Any other topic under the root is rejected as `INVALID_TOPIC`.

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
{
  "ts": "2026-12-10T08:00:00.000Z",
  "uptimeSeconds": 3600,
  "firmwareVersion": "1.4.2",
  "devices": [{ "device": "EM-001", "connected": true }]
}
```

`devices` reports the gateway's field-bus link per device. `connected: true` marks the device as seen;
`connected: false` moves it to `OFFLINE` immediately (`reason: FIELD_LINK_DOWN`). `uptimeSeconds` and
`firmwareVersion` are stored on the gateway (`reported` metadata).

### Status (Last Will)

```json
{ "state": "offline", "ts": "2026-12-10T08:00:00.000Z" }
```

Register `{"state":"offline"}` as the **Last Will** (QoS 1, retained) and publish `{"state":"online"}` (retained)
right after connecting. `offline` marks the gateway and all its devices `OFFLINE` immediately instead of waiting for
the timeout. A **retained** `online` is ignored, because it may be arbitrarily old; only a live announcement counts
as activity. An `offline` status (live or retained) takes an `ONLINE` gateway offline; the next telemetry or heartbeat
brings it back.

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
| `UNKNOWN_GATEWAY`, `PLANT_MISMATCH` | Topic identity does not match a registered gateway in that plant |
| `INACTIVE_GATEWAY`, `INACTIVE_PLANT`, `UNKNOWN_DEVICE`, `INACTIVE_DEVICE` | Configuration does not allow the data |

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
| Telemetry for a device | gateway and device `ONLINE` (`TELEMETRY`) |
| Heartbeat | gateway `ONLINE`; listed devices per `connected` |
| Status `online` / `offline` | gateway `ONLINE` / gateway and its devices `OFFLINE` |
| No activity for the offline timeout | `OFFLINE` (`TIMEOUT`), checked every `HEALTH_SWEEP_INTERVAL_MS` |

The timeout is per gateway/device (`offlineTimeoutSeconds`), falling back to `DEVICE_OFFLINE_TIMEOUT_SECONDS`.
Every transition is stored in `connectivity_events` and pushed to dashboards (`device:status`, `gateway:status`).

## HTTP alternative

Gateways that cannot keep an MQTT session can post the same payloads with HTTP Basic auth (gateway code and
password): `POST /api/v1/ingest/telemetry` (body = telemetry payload plus `"device": "EM-001"`) and
`POST /api/v1/ingest/heartbeat`. Validation, idempotency and persistence are identical.
