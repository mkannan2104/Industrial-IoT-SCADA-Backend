# INDUSTRIX — Industrial IoT & SCADA monitoring (MVP)

INDUSTRIX collects telemetry from plant-floor equipment through each device's own MQTT connection. It validates and stores the
data in TimescaleDB and shows it live in a web console with role-based plant access.

> **Monitoring only.** The platform never writes to PLCs or other equipment. See [SECURITY.md](SECURITY.md).

| | |
|---|---|
| Backend | NestJS 12 modular monolith, Prisma 7, PostgreSQL 17 + TimescaleDB, Mosquitto 2.1 (dynamic security), Socket.IO |
| Console | Next.js 16, React Query, Recharts, Lucide icons |
| Shared | `packages/contracts`: Zod schemas, DTOs, MQTT topics, socket events used by every package |
| Agent | `agent/`: reads the equipment and publishes its values (Modbus, serial, OPC UA) |
| Tooling | npm workspaces, TypeScript 6, oxlint / ESLint, Vitest + Supertest, Docker Compose |

## Features

- **Users and roles.** Users sign in with JWT access tokens plus rotating httpOnly refresh cookies. Administrators
  manage configuration; operators see their assigned plants only.
- **Configuration.** Admins set up plants, devices (PLC / energy meter / sensor) and tags with ranges and
  warning/alarm limits. There is no gateway: every device belongs to a plant and is its own MQTT client.
- **Communication protocols per device type.** Energy meters: RS-485 (Modbus RTU), RS-232, Modbus TCP, Ethernet.
  PLCs: OPC UA, Modbus TCP, Ethernet. Sensors: RS-485, Modbus TCP, MQTT. The device form offers only the protocols
  of the chosen type, with the settings that protocol needs.
- **Device credentials.** Each device gets its own MQTT credentials and ACL, provisioned in the broker
  automatically. The secret is shown once, can be rotated, and the device can be deactivated.
- **Ingestion.** MQTT QoS 1 with a persistent session and at-least-once delivery. Messages are validated per
  reading, duplicate writes have no effect, and failures are retried with backoff. Devices can also send over HTTP.
- **Device health.** Each device is tracked as online or offline using telemetry, heartbeats, the MQTT
  Last Will and per-device timeouts. Every change is recorded in a connectivity history.
- **Console.** Fleet dashboard, live monitoring (Socket.IO, per-plant rooms), history charts with automatic
  aggregation, CSV export, and an audit trail.
- **Protocol settings and connection tests.** Devices carry validated settings per protocol: Modbus TCP (IP/host,
  port, unit ID), RS-485 and RS-232 (serial port, baud rate, data bits, parity, stop bits, slave ID), Ethernet (IP/host,
  port and unit ID, registers over a TCP socket), OPC UA (endpoint URL, security mode/policy, authentication). "Test connection" of a saved device asks
  the **device's agent** to run a read-only test (serial port → exchange with CRC check, or DNS → TCP → Modbus read,
  or OPC UA handshake → session → read) and streams each step live, ending with a result or a coded error with
  troubleshooting guidance.
- **Tag sources and device configuration.** Each tag says where its value comes from on the device (Modbus register
  type, address, format, word order, bit, scale/offset; OPC UA node ID; optional field name for MQTT).
  The platform validates sources per protocol, refuses inconsistent serial lines (shared baud rate/parity/stop bits,
  unique slave IDs) and duplicate Modbus TCP units, and serves each device its configuration (settings, tags with
  sources) over HTTP, announced by a retained MQTT notice whenever it changes. Connection tests can read a chosen
  tag, register or node and report the decoded value.

## Quick start (Docker)

Prerequisites: Docker with Compose v2, Node.js ≥ 24.11 and npm (only for local development).

```bash
cp .env.example .env
# Replace every "change-me" value, e.g. with: openssl rand -base64 48
# Keep POSTGRES_PASSWORD and the password inside DATABASE_URL identical.

docker compose up -d --build                        # database, broker, backend (runs migrations), console
docker compose exec backend node dist/cli/seed.js   # creates SEED_ADMIN_* / SEED_OPERATOR_* users
```

Then open:

| URL | What |
|---|---|
| http://localhost:3000 | Console. Sign in with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`, or the operator account. |
| http://localhost:4000/api/docs | Swagger UI. The OpenAPI JSON is at `/api/docs/openapi.json`. |

All ports are bound to `127.0.0.1`.

Create plants, devices and tags in the console. The credentials shown once when a device is created start its
**agent**, the program in [`agent/`](agent/) that reads the equipment (Modbus TCP, Ethernet, RS-485, RS-232 or OPC UA,
read-only) and publishes the values:

```bash
INDUSTRIX_API_URL=http://localhost:4000 INDUSTRIX_MQTT_URL=mqtt://localhost:1883 \
INDUSTRIX_DEVICE_CODE=EM-001 INDUSTRIX_DEVICE_SECRET=... npm run agent
```

Options, Docker (`docker compose --profile agent up -d agent`), serial ports and troubleshooting are in
[docs/AGENT.md](docs/AGENT.md); the message formats are in [docs/MQTT.md](docs/MQTT.md).

## Local development

```bash
cp .env.example .env && npm ci
npm run infra:up          # TimescaleDB + Mosquitto only
npm run db:migrate        # prisma migrate deploy
npm run db:seed
npm run dev:backend       # http://localhost:4000 (watch mode)
npm run dev:frontend      # http://localhost:3000
```

## Commands

| Command | Does |
|---|---|
| `npm run lint` | oxlint (type-aware, warnings are errors) for contracts, and backend; ESLint for the console |
| `npm run typecheck` | `tsc --noEmit` in every workspace |
| `npm test` | Unit tests: contracts, backend and console |
| `npm run infra:test:up` / `infra:test:down` | Disposable test database (port 55432) and broker (port 18883), stored in tmpfs |
| `npm run test:integration` | Backend against the real test database and broker. Recreates the database and applies all migrations first. |
| `npm run test:e2e` | Full HTTP + MQTT + Socket.IO scenarios against the running application |
| `npm run build` | Builds every workspace. Needs the URL variables from `.env`. |

Integration and e2e tests need `npm run infra:test:up` first. They run sequentially and use only the test containers.

## Test and build status

Last full run, 2026-12-10, on macOS with Node 26:

| Suite | Result |
|---|---|
| Contracts unit | 40 passed |
| Backend unit | 56 passed |
| Backend integration (real TimescaleDB + Mosquitto) | 43 passed |
| Backend e2e | 52 passed |
| Console unit | 119 passed |
| Agent unit | 120 passed |
| Lint, typecheck, build in all workspaces | pass |
| `docker compose up --build` | All 4 services healthy, containers run as non-root |

What the suites cover:
- **Credentials and access:** invalid credentials, refresh rotation and reuse detection, rate limiting,
  forbidden/hidden plant access for operators, and RBAC on every admin endpoint.
- **Validation and ingestion:** validation and conflict errors; invalid tags, duplicates, stale and future
  timestamps; ACL violations, deactivation and credential rotation at the broker.
- **Resilience and health:** persistent-session redelivery after a backend restart, reconnection after a broker
  restart, worker errors and retries, offline detection and Last Will.
- **Realtime:** socket authorization, room isolation, token expiry.
- **Acceptance:** a full 14-step scenario.

## Repository layout

```
packages/contracts/   Shared Zod schemas, DTOs, MQTT topics, socket events
backend/              NestJS API, ingestion, device health, realtime (src/modules/*), Prisma schema + migrations
  test/integration/   Tests against real TimescaleDB + Mosquitto
  test/e2e/           End-to-end HTTP / MQTT / Socket.IO scenarios
frontend/             Next.js console (src/app routes, src/features screens, src/components design system)
infra/mosquitto/      Broker configuration, bootstrap and healthcheck
docs/                 Architecture, API, MQTT, realtime, limitations, plan
```

## Configuration

All configuration comes from environment variables, documented in [.env.example](.env.example). The backend
validates them at start-up and refuses to start with a clear list of problems. Main variables:

| Variable | Purpose |
|---|---|
| `DATABASE_URL`, `DATABASE_POOL_SIZE` | PostgreSQL connection |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | Database container |
| `PORT`, `CORS_ORIGINS`, `TRUST_PROXY_HOPS`, `SWAGGER_ENABLED` | HTTP API |
| `JWT_ACCESS_SECRET` (≥ 32 chars), `JWT_ACCESS_TTL_SECONDS`, `REFRESH_TOKEN_TTL_DAYS`, `COOKIE_SECURE` | Authentication |
| `MQTT_URL`, `MQTT_SERVICE_USERNAME`, `MQTT_SERVICE_PASSWORD`, `MQTT_CLIENT_ID`, `MQTT_INGESTION_ENABLED` | Broker service account and ingestion session |
| `DEVICE_OFFLINE_TIMEOUT_SECONDS`, `HEALTH_SWEEP_INTERVAL_MS` | Device health |
| `CONNECTION_TEST_TIMEOUT_SECONDS` (5–300, default 45) | Deadline for a device agent to finish a connection test |
| `TELEMETRY_MAX_AGE_SECONDS`, `TELEMETRY_MAX_FUTURE_SKEW_SECONDS` | Accepted timestamp window |
| `REALTIME_FLUSH_INTERVAL_MS` | Live update batching |
| `BACKEND_INTERNAL_URL`, `NEXT_PUBLIC_SOCKET_URL` | Console: API proxy target and browser socket URL (both required at build time) |
| `SEED_ADMIN_*`, `SEED_OPERATOR_*` | Development seed accounts |
| `LOG_LEVEL`, `NODE_ENV` | Runtime |

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): system and module diagrams, data flow, ER diagram, decisions
- [docs/API.md](docs/API.md): REST endpoints, error codes, conventions
- [docs/MQTT.md](docs/MQTT.md): topic and payload specification, delivery semantics, rejection codes
- [docs/REALTIME.md](docs/REALTIME.md): Socket.IO events and authorization
- [SECURITY.md](SECURITY.md): safety scope, OT/IT separation, security controls, production checklist
- [docs/LIMITATIONS.md](docs/LIMITATIONS.md): known limitations, risks, deviations from the brief
- [docs/PLAN.md](docs/PLAN.md): implementation plan and progress
