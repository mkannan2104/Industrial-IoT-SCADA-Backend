# INDUSTRIX — Implementation Plan & Progress

## Repository inspection (2026-12-10)
The repository contained only `LICENSE` (Apache-2.0) and a single initial commit. There was no code,
package manifest, ORM or convention to preserve, so the architecture below was established from scratch.

Toolchain verified locally: Node 26, npm 11, Docker 29 / Compose v5, Mosquitto 2.1 (Homebrew).

## Architecture decisions
| Area | Decision | Rationale |
|---|---|---|
| Repo layout | npm workspaces: `backend/`, `frontend/`, `simulator/`, `packages/contracts/` | One checkout, shared realtime/MQTT contracts, independent builds |
| Backend | NestJS 12 modular monolith, TypeScript 6.0 | TS 7 is not yet supported by ts-jest / typescript-eslint |
| ORM | Prisma 7 (`prisma-client` generator + `@prisma/adapter-pg`) | Typed queries, reproducible SQL migrations; raw SQL migration for TimescaleDB |
| Database | PostgreSQL 17 + TimescaleDB, `telemetry_readings` hypertable | Falls back to a plain indexed table when the extension is unavailable |
| Telemetry key | `PRIMARY KEY (tag_id, time)` | Natural idempotency key: duplicate deliveries become `ON CONFLICT DO NOTHING` |
| MQTT | Mosquitto 2 + dynamic-security plugin | Broker authenticates every gateway; the backend provisions a per-gateway client + ACL role |
| Delivery semantics | QoS 1, persistent session, PUBACK only after DB commit | At-least-once into PostgreSQL; duplicates removed by the primary key |
| Backpressure | One in-flight message per subscriber; bounded retry | No unbounded in-memory queues; the broker queues (bounded by `max_queued_messages`) |
| Realtime | Socket.IO namespace `/realtime`, JWT handshake, plant rooms | Per-plant authorization; telemetry coalesced per tag and flushed every second |
| Module decoupling | In-process typed domain event bus | Telemetry / health publish events; realtime subscribes — no circular imports |
| Auth | Argon2id passwords, 15 min access JWT (memory), rotating refresh token (httpOnly cookie, hashed in DB, reuse detection) | |
| Authorization | Roles `ADMIN` (global) and `OPERATOR` (read-only, assigned plants only) | Enforced in services through `PlantAccessService` |
| Redis | Not used | Single instance MVP: throttling and socket rooms are in-process. Redis adapter documented as scale-out step |
| Frontend | Next.js 16 App Router, Tailwind 4 tokens, Radix primitives, TanStack Query, Recharts, Lucide | |
| Tests | Jest + Supertest (backend, real Postgres + Mosquitto through Docker), Vitest + Testing Library (frontend) | |

## Task checklist
- [x] Workspace scaffolding, lint, TS config
- [x] Docker Compose: TimescaleDB, Mosquitto (dynsec), backend, frontend
- [x] Prisma schema, migrations (hypertable + fallback), seed
- [x] Common: config validation, error envelope, logging, pagination, domain events
- [x] Auth (login/refresh/logout/me/change password), throttling, audit of security events
- [x] Users (admin CRUD, role + plant assignments)
- [x] Plants
- [x] Gateways (credential provisioning + rotation, broker sync)
- [x] Devices
- [x] Tags
- [x] Telemetry ingestion (MQTT + protected HTTP), validation, dedupe, persistence, queries
- [x] Device health (heartbeats, offline sweep, connectivity events)
- [x] Dashboard summary
- [x] Audit log
- [x] Realtime gateway (Socket.IO)
- [x] Simulator + demo provisioning script
- [x] Frontend design system + all screens
- [x] Tests: unit, integration, e2e, frontend
- [x] Docs: README, architecture, ER, MQTT spec, socket spec, API, security, limitations

## Status (2026-12-10)
All items are implemented and verified. Test counts and commands are in the [README](../README.md#test-and-build-status).
Deviations from the brief (Vitest instead of Jest, no Redis, native selects) and remaining risks are listed in
[LIMITATIONS.md](LIMITATIONS.md).
