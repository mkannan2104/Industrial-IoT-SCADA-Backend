# Known limitations, risks and future work

This MVP is complete for its stated scope and is tested against real PostgreSQL/TimescaleDB and Mosquitto (see the
test section of the [README](../README.md)). The points below are deliberate scope cuts or known risks.

## Scaling and availability

| Limitation | Impact | Path forward |
|---|---|---|
| **Single ingestion instance.** The backend holds one persistent MQTT session (`MQTT_CLIENT_ID`). Two instances with the same id would take over each other's session; with different ids, both would process every message (idempotent, but double work). | Ingestion throughput is bounded by one process handling messages sequentially. Not load-tested beyond the integration suites. | MQTT v5 shared subscriptions (`$share/industrix/…`) per instance, or a broker → queue bridge; then load-test. API-only replicas can run with `MQTT_INGESTION_ENABLED=false`. |
| **Realtime is in-process.** Socket events are produced by the instance that ingested the data. | Behind a load balancer, sockets on other instances would miss events. | Socket.IO Redis/Postgres adapter, or route ingestion events through `LISTEN/NOTIFY`. |
| **Ingestion statistics are per process** and reset on restart. | Not suitable for long-term SLO reporting. | Export Prometheus metrics. |
| **No HA broker.** One Mosquitto instance; queued messages survive restarts (persistence) but not loss of its volume. | Broker outage stops ingestion; device agents buffer according to their own capabilities. | Clustered broker (EMQX/HiveMQ) or Mosquitto with replicated storage. |
| **Broker queue bound** `max_queued_messages 10000` per session. | During a long backend outage under high message rates, the broker discards new messages once the queue is full. | Size the bound for the expected outage window, or add a durable queue. |

## Data

* **No retention or compression policy** is configured on the hypertable; storage grows without bound. Add
  `add_compression_policy` / `add_retention_policy` (and continuous aggregates for long-range charts) per site
  requirements.
* Values are stored as `float8`. Integer tags beyond 2^53 and string/enum tags are not supported.
* Readings are keyed by `(tag, timestamp)` with millisecond precision. Two different values for the same tag and
  millisecond are treated as duplicates (first one wins).
* Late data older than `TELEMETRY_MAX_AGE_SECONDS` (default 7 days) is rejected rather than back-filled.
* History endpoint: at most 8 tags, 31 days, 10 000 raw rows per tag (newest kept, flagged `truncated`).
* No unit conversion or calculated tags.

## Functionality

* Alarm/warning limits are visual only: no alarm acknowledgment, shelving, notification (e-mail/SMS) or alarm
  history (ISA-18.2 alarm management is out of scope).
* No remote actuation or write-back to equipment, by design ([SECURITY.md](../SECURITY.md)).
* Connection tests are executed by the device's agent, and only for saved devices (there is no test of unsaved
  settings, because there is nothing yet to run it). No agent runtime is bundled: the software that talks to the
  equipment must implement the serial and OPC UA stages of the contract in [MQTT.md](MQTT.md#connection-tests-diagnostics).
* Tag sources describe single values (one register, register pair, bit or node). Block reads, arrays, strings,
  64-bit and BCD formats, Modbus write/command registers and OPC UA subscriptions or method calls are not modelled;
  the platform stores the mapping and hands it to the device's agent, it does not poll devices itself.
* RS-485 consistency is checked by serial port path as entered; aliases of one adapter (`/dev/ttyUSB0` and
  `/dev/serial/by-id/…`) cannot be recognised, and devices of different plants are never compared.
* Device configuration notices are retained per device and re-published after a restart; an agent that cannot
  reach the HTTP API cannot download a new configuration even though it sees the notice.
* Connection-test deadlines are enforced by a timer plus a 5-second sweep per backend instance; with several
  instances each one sweeps (the state change is conditional, so a test is finished only once).
* Devices are provisioned manually through the API/console; there is no zero-touch enrolment or certificate
  (mTLS) authentication.
* Ethernet means Modbus registers over a TCP socket on an explicit port. Vendor protocols such as EtherNet/IP or
  Profinet are not modelled.
* Single tenant; no SSO/OIDC, MFA or self-service password reset (administrators reset passwords).
* The console's monitoring chart keeps a gap for the period a socket was disconnected until the page is reloaded
  (latest values and status are re-synchronised automatically).
* Console option lists (plants, devices, users in pickers) load the first 100 items (tags: 500); large
  fleets need search-backed pickers.

## Operational

* TLS is not configured in the Compose stack (local evaluation only; all ports bound to `127.0.0.1`).
* Rate limiting is in-memory per instance.
* No automated backups; use standard PostgreSQL tooling.
* Toolchain is very recent (Node 24+, TypeScript 6, NestJS 12, Next.js 16, Prisma 7). TypeScript 7 is not yet usable
  because ts-based tooling (typescript-eslint) does not support it.

## Deviations from the original brief

| Brief | Implementation | Reason |
|---|---|---|
| Jest for tests | Vitest + Supertest | NestJS 12 is ESM-only; Vitest is the Nest 12 default and runs ESM natively. Jest's ESM mode is still experimental. |
| Redis (implied for caching/realtime) | Not used | MQTT persistent sessions provide durable buffering; an in-process LRU cache and event bus suffice for one instance. See scaling table. |
| Radix Select in the console | Styled native `<select>` | Accessible, works with react-hook-form, supports an empty "All" option. |
