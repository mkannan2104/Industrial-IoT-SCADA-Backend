# Security

## Safety scope: monitoring only

INDUSTRIX **observes** industrial equipment. It has no write path to PLCs, drives, valves or any other actuator:

* Gateways **publish** to their own topics. The only thing a gateway may subscribe to is its own
  connection-test request topic (`industrix/v1/{plant}/{gateway}/diagnostics/request`); every other subscription is
  denied by the broker, and a gateway cannot publish to that request topic itself.
* The only downlink is the **connection test**, and it is read-only by contract: a request describes one read
  (Modbus FC03/FC04 of 1–4 registers, or an OPC UA read of one variable). There is no write variant in the schema, a
  gateway must refuse anything else, and only administrators can start a test (audited, one per gateway at a time,
  with a deadline).
* The API has no endpoint that writes values to field devices. The platform never connects to field devices itself:
  the gateway runs the test inside the OT zone and reports the outcome. Device `protocolConfig` holds addressing
  only (host/port/unit, serial line settings and slave ID, OPC UA endpoint and security mode). OPC UA passwords are
  never stored by the platform; only the user name is, and the password is configured on the gateway.
* Alarm/warning limits are visual indicators. They are **not** a safety function and must not replace interlocks,
  safety PLCs or alarm systems engineered to IEC 61511 / IEC 62061 or local regulations.

Adding remote actuation would require a separate design (command authorization, two-person rules, interlocks,
site-local confirmation, full audit) and is out of scope.

## OT / IT separation

Recommended deployment (IEC 62443 zones and conduits):

```
[Field devices] ──fieldbus──> [Edge gateway] ══ outbound MQTT/TLS only ══> [Broker in DMZ] <── [Platform] <── [Users]
     OT zone                     OT boundary                                 DMZ / IT zone
```

* Gateways initiate **outbound** connections only; no inbound ports are opened into the OT network.
* Run the broker in a DMZ and terminate TLS (8883) there. The Compose file binds every port to `127.0.0.1` and is
  meant for local evaluation, not for exposure to a network.
* The broker's administration interface is the `$CONTROL/dynamic-security` topic, usable only by the backend service
  account. There is no web/HTTP admin endpoint and no WebSocket listener.
* Gateways authenticate with their own credentials and are confined by ACL to
  `industrix/v1/{plant}/{gateway}/#` (publish) and their own diagnostics request topic (subscribe), so a compromised
  gateway cannot impersonate another one or read another gateway's requests.
* The backend service account publishes connection-test requests through the `industrix-service` role
  (publish `industrix/v1/+/+/diagnostics/request` only), created automatically on first use.

## Authentication and sessions

| Control | Implementation |
|---|---|
| Passwords | argon2id with OWASP parameters (19 MiB memory, t=2, p=1); minimum 12 characters with upper/lower case and a digit |
| Login | Generic error for unknown user and wrong password; constant-time verification against a dummy hash for unknown users; 10 attempts/min per client; every success and failure audited |
| Access token | JWT HS256, 15 min, secret ≥ 32 characters (the example secret is refused in production), algorithm pinned on verification; kept in memory by the console, never in storage |
| Refresh token | 48-byte random, stored as SHA-256 hash; httpOnly, SameSite=Strict, `Secure` with `COOKIE_SECURE=true`, path `/api/v1/auth`; single-use rotation; reuse outside a 10 s race window revokes the whole session family and is audited |
| CSRF | Cookie is SameSite=Strict and only sent to the auth path; refresh/logout also reject untrusted `Origin` headers; all other endpoints require a bearer token |
| Session revocation | Logout, password change (other sessions), password reset, user deactivation |
| Principal freshness | User, role and plant assignments are loaded from the database on every request and periodically for sockets |

## Authorization

* Roles: `ADMIN` (configuration, users, audit) and `OPERATOR` (read-only, assigned plants only).
* Plant isolation is applied in every query through `PlantAccessService`, not only in controllers. Composite foreign
  keys keep `plant_id` consistent along gateway → device → tag, so scoping by one column is sound.
* Out-of-scope lookups return 404 to avoid revealing existence.
* Socket rooms are authorized per plant on join and re-checked every 60 s.

## Secrets handling

* Gateway passwords: 32 random bytes, returned **once** (creation or rotation), stored only as a SHA-256 hash (high
  entropy, so a slow KDF is not needed) and as Mosquitto's own salted PBKDF2 hash. Never logged, never included in
  audit details (audit details pass through `redactSecrets`).
* Logs: pino redacts `authorization`, `cookie`, `set-cookie` and any `password`, `secret`, `token`, `accessToken`,
  `refreshToken` field. Request bodies are not logged.
* Configuration comes from environment variables validated at start-up; nothing secret is hardcoded. `.env` is
  git-ignored and excluded from Docker build contexts. The simulator's local credential file
  (`simulator/.demo/gateway.json`) is created with mode 600 and git-ignored.

## Input handling

* Every request body, query and route parameter is validated with Zod (shared with the console).
* MQTT payloads: 64 KiB limit, JSON schema validation, ≤ 500 readings, per-tag type/range/timestamp checks.
* SQL is generated by Prisma or written as tagged templates with bound parameters.
* HTTP hardening: Helmet headers on the API; `X-Frame-Options: DENY`, `nosniff` and a strict referrer policy on the
  console; CORS limited to `CORS_ORIGINS`; global and per-route rate limits.

## Containers

Both application images run as the unprivileged `node` user, contain only runtime dependencies (compilers and dev
tooling stay in the build stages), and receive configuration only through the environment.

## Production checklist

- [ ] TLS everywhere: HTTPS in front of the console/API (`COOKIE_SECURE=true`), MQTT over TLS 8883 for gateways
- [ ] Strong unique values for `JWT_ACCESS_SECRET`, `MQTT_SERVICE_PASSWORD`, `POSTGRES_PASSWORD`
- [ ] Set `TRUST_PROXY_HOPS` to the number of reverse proxies so audit IPs and rate limits use the client address
- [ ] `SWAGGER_ENABLED=false` if the API documentation should not be public
- [ ] Remove or change the seeded accounts (`SEED_*`) after first sign-in
- [ ] Database backups and log retention per site policy
- [ ] Network segmentation as above; broker reachable from gateways only

## Reporting a vulnerability

Report suspected vulnerabilities privately to the repository maintainers instead of opening a public issue.
