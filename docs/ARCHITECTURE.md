# Architecture

INDUSTRIX is a **monitoring-only** Industrial IoT platform: edge gateways publish field data over MQTT; the platform
validates, stores and visualises it. It never writes to PLCs or other equipment.

## System overview

```mermaid
flowchart LR
  subgraph OT["OT network (plant floor)"]
    PLC["PLCs / energy meters / sensors"] -- "Modbus, OPC UA… (read only)" --> GW["Edge gateway<br/>(per-gateway MQTT credentials)"]
  end

  subgraph DMZ["Platform"]
    MQ["Mosquitto 2.1<br/>dynamic security, per-gateway ACL"]
    subgraph BE["Backend: NestJS modular monolith"]
      ING["MQTT ingestion<br/>(persistent session, QoS 1)"]
      TEL["Telemetry<br/>validate, dedupe, persist"]
      HEALTH["Device health<br/>online/offline, sweep"]
      BUS(("Domain event bus"))
      RT["Realtime gateway<br/>Socket.IO /realtime"]
      API["REST API /api/v1<br/>auth, RBAC, config, queries"]
      PROV["Broker provisioning<br/>(dynsec admin)"]
    end
    DB[("PostgreSQL 17 + TimescaleDB<br/>telemetry hypertable")]
    FE["Next.js console<br/>(proxies /api)"]
  end

  GW -- "MQTT publish<br/>industrix/v1/…" --> MQ
  GW -. "HTTPS ingest (Basic auth, optional)" .-> API
  MQ --> ING --> TEL --> DB
  TEL --> HEALTH --> DB
  TEL --> BUS
  HEALTH --> BUS
  BUS --> RT
  API <--> DB
  PROV -- "$CONTROL/dynamic-security" --> MQ
  Browser["Operator / admin browser"] --> FE --> API
  Browser -- "WebSocket (JWT)" --> RT
```

| Component | Technology | Responsibility |
|---|---|---|
| Edge gateway | customer hardware | Polls field devices, publishes telemetry, heartbeat and status |
| Broker | Mosquitto 2.1 + dynamic security | Authenticates each gateway; ACL limits it to its own topic prefix |
| Backend | NestJS 12 (ESM), Prisma 7, mqtt.js 5, Socket.IO 4 | REST API, ingestion, device health, realtime fan-out, audit |
| Database | PostgreSQL 17 + TimescaleDB | Configuration, users, audit; telemetry in a hypertable |
| Console | Next.js 16 (App Router), React Query, Recharts | Operations UI; server-side proxy for `/api` so the refresh cookie is first-party |

## Backend modules

The backend is a modular monolith: each feature is a Nest module with its own controller/service/repository code,
and cross-feature reactions go through a typed in-process **domain event bus** so that producers never import
consumers.

| Module | Owns | Publishes / consumes |
|---|---|---|
| `auth` | login, refresh-token rotation, guards (`JwtAuthGuard`, `RolesGuard`) | — |
| `access` | `PlantAccessService`: plant scope of the caller, applied in every query | — |
| `users`, `plants`, `gateways`, `devices`, `tags` | configuration CRUD, validation, audit | publish `config.changed` |
| `broker` | gateway accounts/roles in Mosquitto via `$CONTROL/dynamic-security/v1` | — |
| `telemetry` | ingestion pipeline, gateway registry cache, latest/history queries, HTTP ingest | publishes `telemetry.persisted`; consumes `config.changed` (cache invalidation) |
| `mqtt` | broker subscription, message handling, retry/ack policy | — |
| `device-health` | status transitions, offline sweep, connectivity history | publishes `connectivity.changed` |
| `realtime` | Socket.IO gateway, per-plant rooms, coalesced telemetry broadcast | consumes `telemetry.persisted`, `connectivity.changed`, `config.changed` |
| `dashboard` | fleet and plant summaries | — |
| `gateway-config` | builds the configuration a gateway polls (devices, settings, tag sources), content-hash version, retained MQTT notice on change | consumes `config.changed` |
| `connection-tests` | gateway-executed connection tests: request publish, progress from `diagnostics/response`, deadlines | publishes `connection-test.updated` (consumed by `realtime`) |
| `audit` | append-only audit records (written in the same transaction as the change) | — |
| `health` | liveness/readiness | — |

Shared infrastructure lives in `backend/src/common` (config validation, error envelope, logging with redaction,
Prisma, pagination, event bus) and the cross-cutting contract (DTOs, Zod schemas, MQTT topics, socket events) in
`packages/contracts`, which both backend and frontend import.

## Telemetry data flow

```mermaid
sequenceDiagram
  participant GW as Gateway
  participant MQ as Mosquitto
  participant ING as MqttIngestionService
  participant TEL as TelemetryIngestionService
  participant DB as PostgreSQL/Timescale
  participant H as DeviceHealthService
  participant RT as Realtime
  GW->>MQ: PUBLISH QoS1 …/EM-001/telemetry
  MQ->>ING: deliver (persistent session)
  ING->>TEL: topic + payload (one message at a time)
  TEL->>TEL: size, JSON, schema, gateway/plant/device checks (cached registry)
  TEL->>TEL: per reading: tag known/active, type, range, timestamp window
  TEL->>DB: INSERT … ON CONFLICT (tag_id, time) DO NOTHING + latest-value upsert (one transaction)
  TEL->>H: recordActivity (atomic conditional UPDATE → transitions)
  H->>DB: status + connectivity_events
  TEL-->>RT: telemetry.persisted (after commit)
  H-->>RT: connectivity.changed (after commit)
  ING->>MQ: PUBACK (only now)
  RT->>RT: coalesce newest value per tag, flush every 1 s per plant room
```

**Delivery semantics.** At-least-once from broker to database: PUBACK is sent only after the commit, transient
errors are retried with capped backoff without acknowledging, the MQTT v5 session survives backend restarts (24 h
expiry), and inserts are idempotent on `(tag_id, time)`. Permanent rejections are acknowledged and counted so a bad
message cannot block the queue. Details: [MQTT.md](MQTT.md).

**Device health.** Transitions are single conditional `UPDATE … RETURNING` statements that return the previous
status, so concurrent paths (MQTT, HTTP, sweep) cannot record the same transition twice. The periodic sweep uses
`FOR UPDATE SKIP LOCKED`.

**Realtime.** Events are emitted only after commit, coalesced to the newest value per tag per flush interval, and
sent only to sockets that joined the plant room after an authorization check. Details: [REALTIME.md](REALTIME.md).

## Data model

```mermaid
erDiagram
  USER ||--o{ PLANT_ASSIGNMENT : "operator scope"
  PLANT ||--o{ PLANT_ASSIGNMENT : ""
  USER ||--o{ REFRESH_TOKEN : "sessions (hashed)"
  USER |o--o{ AUDIT_LOG : "actor"
  PLANT ||--o{ GATEWAY : ""
  GATEWAY ||--o{ DEVICE : ""
  PLANT ||--o{ DEVICE : "denormalised plant_id"
  DEVICE ||--o{ TAG : ""
  PLANT ||--o{ TAG : "denormalised plant_id"
  TAG ||--o{ TELEMETRY_READING : "hypertable"
  TAG ||--o| TAG_LATEST_VALUE : ""
  PLANT ||--o{ CONNECTIVITY_EVENT : ""
  GATEWAY ||--o{ CONNECTION_TEST : "runs"
  DEVICE |o--o{ CONNECTION_TEST : "null for unsaved settings"
  USER |o--o{ CONNECTION_TEST : "requested by"

  USER {
    uuid id PK
    varchar email UK "lower-case (CHECK)"
    text password_hash "argon2id"
    enum role "ADMIN | OPERATOR"
    bool is_active
  }
  REFRESH_TOKEN {
    uuid id PK
    char64 token_hash UK "SHA-256"
    uuid family_id "rotation chain"
    timestamptz expires_at
    timestamptz revoked_at
  }
  PLANT {
    uuid id PK
    text code UK "immutable, in MQTT topics"
    text name
    text timezone
    bool is_active
  }
  GATEWAY {
    uuid id PK
    text code UK "MQTT username"
    uuid plant_id FK
    char64 secret_hash "SHA-256, never returned"
    enum status
    timestamptz last_seen_at
    int offline_timeout_seconds
    jsonb metadata
    jsonb reported "firmware, uptime"
  }
  DEVICE {
    uuid id PK
    uuid gateway_id FK "composite FK (gateway_id, plant_id)"
    text code "unique per gateway"
    enum type "PLC | ENERGY_METER | SENSOR"
    enum protocol
    jsonb protocol_config
    enum status
  }
  CONNECTION_TEST {
    uuid id PK
    uuid gateway_id FK "composite FK (gateway_id, plant_id)"
    uuid device_id FK "nullable"
    enum status "PENDING | RUNNING | SUCCEEDED | FAILED | TIMED_OUT"
    jsonb config "settings tested"
    jsonb steps
    text error_code
    timestamptz expires_at "deadline (CHECK > requested_at)"
    timestamptz finished_at "set iff final status (CHECK)"
  }
  TAG {
    uuid id PK
    uuid device_id FK "composite FK (device_id, plant_id)"
    text key "unique per device"
    enum data_type "FLOAT | INTEGER | BOOLEAN"
    float range_min_max "physical range (rejects)"
    float warn_alarm_limits "display only"
    int polling_interval_ms
    jsonb source "register / node / field, validated per protocol (null = not mapped)"
  }
  TELEMETRY_READING {
    uuid tag_id PK
    timestamptz time PK
    float value
    enum quality
    timestamptz received_at
  }
  TAG_LATEST_VALUE {
    uuid tag_id PK
    timestamptz time
    float value
    enum quality
  }
  CONNECTIVITY_EVENT {
    uuid id PK
    enum entity_type "GATEWAY | DEVICE"
    enum from_status
    enum to_status
    text reason
    timestamptz occurred_at
  }
  AUDIT_LOG {
    uuid id PK
    text action
    text entity_type
    uuid entity_id
    jsonb details "secrets redacted"
    varchar ip_address
    timestamptz occurred_at
  }
```

Integrity rules enforced by the database (migration `20261210071900_timescale_and_constraints`): composite foreign
keys keep `plant_id` consistent along gateway → device → tag (so plant scoping can filter on one column), CHECK
constraints on code formats, lower-case e-mails, timeout and polling ranges, ordered limits and finite values.
`telemetry_readings` is a TimescaleDB hypertable (1-day chunks); on plain PostgreSQL the migration falls back to a
regular table with the same keys, and history queries use `date_bin` so they work on both.

## Key decisions

| Decision | Rationale |
|---|---|
| Modular monolith | One deployable keeps transactions simple at MVP scale; module boundaries and the event bus allow extraction later |
| No Redis / queue | MQTT persistent sessions already provide durable buffering and backpressure; single-instance realtime needs no adapter. Revisit for horizontal scaling (see [LIMITATIONS.md](LIMITATIONS.md)) |
| Mosquitto dynamic security | Per-gateway credentials and ACLs managed by the backend without restarts or files |
| Readings stored as `float8` with quality | One narrow hypertable for all tag types (booleans as 0/1) keeps queries and compression simple |
| Refresh token in httpOnly cookie via same-origin proxy | Access token lives only in memory; the refresh token is unreadable by scripts and SameSite=Strict |
| Vitest instead of Jest | NestJS 12 is ESM-only; Jest's ESM support is experimental. Vitest is the Nest 12 default |
| Prisma 7 (not 8 RC) | Latest stable; driver adapter `@prisma/adapter-pg` |
