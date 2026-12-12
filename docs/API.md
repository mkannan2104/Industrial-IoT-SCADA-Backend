# REST API

* Base path: `/api/v1`. Interactive OpenAPI documentation (generated from the Zod contracts) at **`/api/docs`**
  when `SWAGGER_ENABLED=true`; the JSON document is at `/api/docs/openapi.json`.
* Request and response types: [`packages/contracts`](../packages/contracts/src).

## Conventions

| Topic | Convention |
|---|---|
| Authentication | `Authorization: Bearer <access JWT>` (HS256, 15 min). Obtain it from `POST /auth/login`; renew with `POST /auth/refresh` (httpOnly cookie `ix_refresh`, path `/api/v1/auth`, SameSite=Strict, rotated on every use). |
| Authorization | Roles `ADMIN` and `OPERATOR`. Operators see only assigned plants. Out-of-scope resources answer **404** (existence is not revealed); an explicit out-of-scope filter such as `?plantId=` answers **403**. The user is re-loaded from the database on every request, so deactivation and role changes apply immediately. |
| Success body | `{ "data": … }`, lists `{ "data": [...], "meta": { "page", "pageSize", "total", "totalPages" } }` |
| Error body | `{ "error": { "code", "message", "details", "requestId" } }`. `details` lists field errors as `[{ "path", "message" }]` for `VALIDATION_FAILED`. |
| Lists | `page` (1…), `pageSize` (≤ 100; tags ≤ 500), `search`, `sortBy`, `sortOrder=asc\|desc`, plus resource filters |
| Request id | An incoming `X-Request-Id` (UUID-like) is adopted, otherwise one is generated; it appears in every log line of the request and in error bodies as `requestId` |
| Rate limits | 300 requests/min per client overall; 10/min for login and change-password; 30/min for refresh; 600/min for ingestion |
| Time | UTC ISO-8601 with offset |

### Error codes

| HTTP | Code | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | Body/query/params invalid (Zod), inconsistent tag limits, wrong current password |
| 401 | `UNAUTHORIZED`, `INVALID_CREDENTIALS`, `SESSION_INVALID`, `ACCOUNT_INACTIVE` | Missing/invalid token, bad login, refresh token unknown/expired/reused |
| 403 | `FORBIDDEN` | Role not allowed, plant not assigned, untrusted `Origin` on cookie endpoints |
| 404 | `NOT_FOUND` | Unknown or out-of-scope resource |
| 409 | `CONFLICT` | Duplicate code/key/e-mail, last active administrator |
| 409 | `DEVICE_OFFLINE`, `TEST_IN_PROGRESS` | Connection test: the device is not online, or it is already running a test |
| 409 | `BUS_CONFLICT` | Device settings clash with another active device in the plant (RS-485/RS-232 line settings, slave ID, Modbus TCP unit); `details` lists the fields |
| 409 | `TAGS_MAPPED` | Protocol family change while tags have sources (`details.count`) |
| 422 | ingestion rejection code (see [MQTT.md](MQTT.md)) | HTTP ingestion message rejected |
| 429 | `RATE_LIMITED` | Rate limit exceeded |
| 503 | `BROKER_UNAVAILABLE` and similar | A dependency needed for the operation is down (e.g. creating a device while the broker is unreachable); nothing is changed |

## Endpoints

Legend: **P** public, **U** any signed-in user (results limited to the caller's plants), **A** administrators,
**G** device Basic auth.

### Auth

| Method | Path | Access | Description |
|---|---|---|---|
| POST | `/auth/login` | P | `{ email, password }` → `{ accessToken, expiresIn, user }`, sets refresh cookie |
| POST | `/auth/refresh` | P (cookie) | Rotates the refresh cookie, returns a new access token. Reuse of a rotated token revokes the session family. |
| POST | `/auth/logout` | P (cookie) | Revokes the session, clears the cookie (204) |
| GET | `/auth/me` | U | Current user, role and plant scope |
| PATCH | `/auth/me` | U | `{ fullName }` |
| POST | `/auth/change-password` | U | `{ currentPassword, newPassword }` (≥ 12 chars, upper/lower/digit); signs out other sessions (204) |

### Users (A)

| Method | Path | Description |
|---|---|---|
| GET | `/users` | Filters: `role`, `isActive`, `search` |
| POST | `/users` | `{ email, fullName, role, password, plantIds? }` |
| GET / PATCH | `/users/:id` | Read; update `fullName`, `role` |
| POST | `/users/:id/deactivate`, `/users/:id/activate` | Deactivation revokes all sessions; the last active administrator cannot be deactivated or demoted |
| POST | `/users/:id/reset-password` | `{ password }`; revokes sessions |
| PUT | `/users/:id/plants` | `{ plantIds }` (operators) |

### Plants, devices, tags

| Method | Path | Access | Description |
|---|---|---|---|
| GET | `/plants` | U | Filters: `isActive`, `search` |
| POST | `/plants` | A | `{ code, name, description?, location?, timezone? }` (`code` immutable) |
| GET / PATCH | `/plants/:id` | U / A | |
| POST | `/plants/:id/deactivate`, `/activate` | A | Inactive plants reject telemetry; history is kept |
| GET / PUT | `/plants/:id/users` | A | Operators assigned to the plant; PUT `{ userIds }` replaces them |
| GET | `/devices` | U | Filters: `plantId`, `type`, `protocol`, `status`, `isActive`, `search` |
| POST | `/devices` | A | `{ plantId, code, name, type, protocol, protocolConfig, manufacturer?, model?, serialNumber?, offlineTimeoutSeconds?, metadata? }` → **201** `{ device, credentials }`: the device is its own MQTT client and **the password is returned only here**. Each type offers its own protocols (energy meter: RS-485, RS-232, Modbus TCP, Ethernet; PLC: OPC UA, Modbus TCP, Ethernet; sensor: RS-485, Modbus TCP, MQTT); another combination is a 400 at `protocol`. `protocolConfig` is validated per protocol (see [MQTT.md](MQTT.md#connection-tests-diagnostics)); errors point at `protocolConfig.<field>`. **Field-bus rules** (active devices of one plant): all RS-485/RS-232 devices on one `serialPort` share baud rate, parity, data and stop bits and have distinct slave IDs; a Modbus TCP unit at one `host:port` belongs to one device → 409 `BUS_CONFLICT` with per-field `details` (`protocolConfig.baudRate`, `.slaveId`, `.unitId`). Switching to another tag-source family (Modbus registers ↔ OPC UA ↔ named fields) is refused with 409 `TAGS_MAPPED` while tags still have sources. |
| GET / PATCH | `/devices/:id` | U / A | Code and plant are immutable |
| POST | `/devices/:id/deactivate`, `/activate` | A | Also disables/enables the device's broker account |
| POST | `/devices/:id/rotate-credentials` | A | New password (returned once); live sessions are disconnected, the old password stops working |
| GET | `/devices/:id/config` | U | The configuration the device's agent downloads: `version` (content hash), validated `protocolConfig` (`null` when incomplete), active tags with validated `source` (`null` when not mapped). Also for inactive devices, so the console can show what *would* be served. |
| GET | `/device-config` | G | The same configuration for the calling device (HTTP Basic with the device code and secret). 401 `DEVICE_UNAUTHORIZED`, 403 for a deactivated device or plant. Rate limited (60/min). |
| POST | `/connection-tests` | A | `{ deviceId, target? }` (saved devices only) → **202** with the test (`PENDING`). `target` chooses what is read: `{ tagId }`, `{ registerType, address }` (Modbus) or `{ nodeId }` (OPC UA); by default the device's first active mapped tag (by key), else holding register 0 / `ServerStatus.State`. The test's `target` field describes it. The device's agent runs it; follow progress with GET or the `connection-test:update` socket event. 409 `DEVICE_OFFLINE`, 409 `TEST_IN_PROGRESS` (`details.testId`), 400 for invalid settings. |
| GET | `/connection-tests` | U | Recent tests, newest first. Filters: `deviceId`, `limit` (≤ 50, default 10) |
| GET | `/connection-tests/:id` | U | One test: `status` (PENDING, RUNNING, SUCCEEDED, FAILED, TIMED_OUT), `steps[]`, `summary`, `error { code, message, hint }`, `metrics` |
| GET | `/tags` | U | Filters: `plantId`, `deviceId`, `dataType`, `isActive`, `search` |
| POST | `/tags` | A | `{ deviceId, key, name, dataType, unit?, decimals?, pollingIntervalMs, rangeMin?, rangeMax?, alarmLow?, warnLow?, warnHigh?, alarmHigh?, source }`. Limits must be ordered `alarmLow ≤ warnLow < warnHigh ≤ alarmHigh` and lie within the range; none for `BOOLEAN`. `source` says where the value comes from on the device and is **required for Modbus and OPC UA devices** (optional for MQTT); it is validated against the device protocol and the data type, errors point at `source.<field>` (see [MQTT.md](MQTT.md#tag-sources)). |
| GET / PATCH | `/tags/:id` | U / A | Key, device and data type are immutable. PATCH accepts `source` (validated) or `source: null` to clear the mapping. |
| POST | `/tags/:id/deactivate`, `/activate` | A | Inactive tags reject readings |

### Telemetry, health and dashboard

| Method | Path | Access | Description |
|---|---|---|---|
| GET | `/telemetry/latest` | U | Latest stored value of every active tag in scope with limits, staleness threshold and device status. Filters: `plantId`, `deviceId` |
| GET | `/telemetry/history` | U | `tagIds` (comma-separated, ≤ 8), `from`, `to` (≤ 31 days), `resolution=auto\|raw`. `auto` returns raw samples when ≤ 1200 are expected, otherwise time buckets with `min/avg/max/count`; raw results are capped at 10 000 rows per tag (newest kept, `truncated: true`). |
| GET | `/telemetry/ingestion-stats` | A | Counters of this backend instance: messages received/processed/retried/rejected by reason, readings accepted/duplicates/rejected |
| GET | `/connectivity-events` | U | Online/offline transitions, newest first. Filters: `plantId`, `deviceId` |
| GET | `/dashboard/summary` | U | Device status counts and active tags per plant in scope (`plantId` optional) |
| GET | `/audit-logs` | A | Filters: `action`, `entityType`, `entityId`, `actorId`, `plantId`, `from`, `to` |
| GET | `/health/live` | P | Process is up |
| GET | `/health/ready` | P | Database reachable and both MQTT connections (ingestion, provisioning) established; 503 otherwise |

### Ingestion (G)

| Method | Path | Description |
|---|---|---|
| POST | `/ingest/telemetry` | Telemetry payload (the device comes from its credentials) → `{ accepted, duplicates, rejected: [{ tag, reason }] }` |
| POST | `/ingest/heartbeat` | Heartbeat payload (204) |

Credentials: HTTP Basic with the device code and its issued password. Failed attempts are audited
(`DEVICE_AUTH_FAILED`). Payloads and semantics: [MQTT.md](MQTT.md).

## Example

```bash
API=http://localhost:4000/api/v1
TOKEN=$(curl -s -X POST $API/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"admin@industrix.local","password":"<SEED_ADMIN_PASSWORD>"}' | jq -r .data.accessToken)
curl -s -H "Authorization: Bearer $TOKEN" "$API/telemetry/latest" | jq '.data[] | {key, value, unit, ts}'
```
