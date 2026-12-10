# Realtime (Socket.IO) event specification

Source of truth: [`packages/contracts/src/realtime.ts`](../packages/contracts/src/realtime.ts). Server implementation:
[`backend/src/modules/realtime/realtime.gateway.ts`](../backend/src/modules/realtime/realtime.gateway.ts).

## Connection

| Item | Value |
|---|---|
| URL | `{NEXT_PUBLIC_SOCKET_URL}/realtime` (namespace `/realtime`), transport `websocket` |
| Authentication | `auth: { token: <access JWT> }` in the handshake. Verified **before** any event is handled. |
| Rejection | `connect_error` with message `UNAUTHORIZED` (missing, invalid or expired token, or inactive user) |
| CORS | origins from `CORS_ORIGINS` |

```ts
import { io } from 'socket.io-client';
const socket = io(`${SOCKET_URL}/realtime`, { transports: ['websocket'], auth: (cb) => cb({ token: accessToken }) });
```

Use the callback form of `auth` so that reconnects send the **current** (refreshed) access token.

## Authorization model

* A socket receives data only for **plant rooms** it joined; joining is authorized per plant
  (administrators: any plant; operators: assigned plants only).
* The user and their plant assignments are re-read from the database on every `plant:subscribe` and for every
  connected socket every 60 s. Deactivated users are disconnected; rooms of plants that are no longer assigned are
  left automatically.
* When the access token expires, the server emits `auth:expired` and disconnects. The client refreshes its token
  (`POST /api/v1/auth/refresh`) and reconnects, then re-joins its rooms.
* At most 200 rooms per socket.

## Client → server

| Event | Payload | Ack (`RoomAck`) |
|---|---|---|
| `plant:subscribe` | `{ plantId: uuid }` | `{ ok: true, plantId }` or `{ ok: false, error: 'INVALID_PAYLOAD' \| 'FORBIDDEN' \| 'NOT_FOUND' }` |
| `plant:unsubscribe` | `{ plantId: uuid }` | same |

A successful subscribe is followed by one `dashboard:summary` for that plant.

```ts
const ack = await socket.timeout(5000).emitWithAck('plant:subscribe', { plantId });
```

## Server → client

All events are emitted only **after** the underlying change was committed to the database. Timestamps are UTC ISO-8601.

### `telemetry:update`

Coalesced per plant: at most one reading per tag (the newest by sample time) per flush interval
(`REALTIME_FLUSH_INTERVAL_MS`, default 1000 ms). Older late-arriving readings never replace newer ones.

```json
{
  "plantId": "6b0c…",
  "seq": 1842,
  "emittedAt": "2026-12-10T08:00:01.002Z",
  "readings": [
    { "tagId": "3f1e…", "deviceId": "a7d2…", "value": 231.4, "quality": "GOOD", "ts": "2026-12-10T08:00:00.000Z" }
  ]
}
```

`seq` increases monotonically per backend process; clients drop batches with a lower `seq` than the last seen
(after a backend restart `seq` starts again, so reset on reconnect). Boolean tags arrive as `1`/`0`.

### `device:status` / `gateway:status`

```json
{
  "plantId": "6b0c…",
  "gatewayId": "c41a…",
  "deviceId": "a7d2…",
  "status": "OFFLINE",
  "previousStatus": "ONLINE",
  "lastSeenAt": "2026-12-10T07:59:30.000Z",
  "changedAt": "2026-12-10T08:00:00.000Z",
  "reason": "TIMEOUT"
}
```

`deviceId` is present on `device:status` only. Status values: `UNKNOWN`, `ONLINE`, `OFFLINE`. Reasons include
`TELEMETRY`, `HEARTBEAT`, `STATUS_ONLINE`, `TIMEOUT`, `GATEWAY_OFFLINE`, `GATEWAY_REPORTED_OFFLINE`,
`FIELD_LINK_DOWN`, `DEACTIVATED`.

### `dashboard:summary`

Sent on subscribe and, debounced (500 ms), after connectivity or configuration changes in the plant.

```json
{
  "plantId": "6b0c…",
  "gateways": { "total": 1, "online": 1, "offline": 0, "unknown": 0 },
  "devices": { "total": 1, "online": 1, "offline": 0, "unknown": 0 },
  "activeTags": 4,
  "generatedAt": "2026-12-10T08:00:00.500Z"
}
```

### `connection-test:update`

Sent to the plant room on every change of a connection test (created, accepted, step progress, result, timeout).
Payload: the same `ConnectionTestDto` as `GET /api/v1/connection-tests/:id`. Clients should keep polling the GET
endpoint while a test is `PENDING`/`RUNNING` if they are not in the plant room, and treat the newest
`steps`/`status` as authoritative (each event carries the full state).

### `auth:expired`

`{ "reason": "TOKEN_EXPIRED" }`, followed by a server-side disconnect.

## Consistency notes

* Realtime is a **view**, not the record, and missed events are not replayed. After a reconnect the console
  re-joins its rooms (receiving a fresh `dashboard:summary`), reloads latest values, device/gateway status, connectivity
  history and the dashboard from the REST API, and then applies live events on top. The live chart on the Monitoring
  page keeps a gap for the disconnected period until the page is reloaded; the History page always shows stored data.
* Events are produced in-process by the instance that ingested the data (see
  [LIMITATIONS.md](LIMITATIONS.md) on horizontal scaling).
