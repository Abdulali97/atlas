# ATLAS architecture

## Process model

One Node.js process (`src/index.ts`) hosts everything:

1. **HTTP API** — Fastify 5 with JSON body parsing, cookie sessions, CSRF, rate limiting.
2. **Static SPA** — `@fastify/static` serves `client/dist` with an SPA fallback for
   deep links; unknown `/api/*` paths still 404 as JSON.
3. **SSE hub** — `/api/stream` keeps one `EventSource`-compatible connection per
   authenticated browser tab, scoped to that user's org and permissions.
4. **Durable job queue** — an in-process worker polls the `jobs` table every
   `ATLAS_JOB_POLL_MS`; claims are atomic (`UPDATE … WHERE status='queued'`), stale
   claims are reclaimed after `ATLAS_JOB_STALE_MS`, failures retry with exponential
   backoff, and jobs that exhaust retries land in `dead`.

There is no external infrastructure: SQLite (WAL) is the only datastore, and the
queue lives in the same database as the domain data, which is what makes
restart-recovery trivial — an unfinished job is simply still `queued`/`running`
in the file after a crash.

## Module map

```
src/index.ts        bootstrap: config → openDb → migrate → seed-if-empty → routes → listen
src/app.ts          Fastify instance: plugins, hooks, error handler, request IDs
src/config.ts       env-driven configuration
src/db.ts           DatabaseSync wrapper: migrations, tx (BEGIN IMMEDIATE), nextSequence
src/security.ts     password hashing (scrypt), redaction, CSRF helpers
src/sessions.ts     session create/verify/destroy, AuthContext, org switching
src/rbac.ts         role → permission matrix, require() guards
src/ratelimit.ts    fixed-window limiter (login brute-force protection)
src/validate.ts     zod schemas: pagination, uuid-ish ids, common bodies
src/errors.ts       HttpError factory → {error:{code,message,requestId,details}}
src/clock.ts        Clock interface; SystemClock + ManualClock (tests inject time)
src/state/          incident.ts, workorder.ts — declarative state machines
src/services/       domain logic: incidents-common, workorders, inventory, sla,
                    escalation, dispatch (recommendations), dedupe, analytics, idempotency
src/routes/         one file per area: auth, admin, assets, incidents(+actions),
                    workorders, inventory, sla, audit, analytics, sse
src/jobs/           queue schema, runner, and the job kinds (sla_scan, session_purge, …)
src/realtime/       SSE hub: per-org fan-out with permission filters
src/audit.ts        audit writer with secret redaction
src/seed.ts         deterministic demo data
```

Frontend (`client/src`): `store.tsx` (session, permissions, theme, toasts, SSE-driven
`dataVersion` counter), `api.ts` (fetch wrapper: CSRF header, idempotency keys,
error envelope), `components.tsx` (shell/nav, tables, modals, pills), `charts.tsx`
(hand-rolled SVG: trend lines, horizontal bars, stacked bars), `pages/*` (13 screens).

## Request lifecycle

1. Fastify hook assigns `requestId` (`req-…`) and logs method/path/status.
2. Auth hook resolves the session cookie → `AuthContext {userId, orgId, email, role, perms}`.
3. Route guard checks the permission for the verb (`requireWrite(req, deps, perm)`);
   writes additionally require the `x-csrf-token` header to match the session token.
4. zod parses params/body/query in strict mode — unknown keys are rejected
   (mass-assignment protection: handlers read explicit fields only).
5. Service function runs inside `db.tx(...)` (`BEGIN IMMEDIATE`), so check-then-write
   sequences are serialized against other writers.
6. Response is a DTO (never raw rows); audits and SSE events are written inside the
   same transaction when they must be atomic with the change.
7. Errors funnel to one handler: `HttpError` → its status + code; anything else →
   500 `internal_error` with the stack logged server-side and only the `requestId`
   returned to the client.

## Concurrency model

SQLite in WAL mode gives one writer at a time. Every multi-statement mutation runs
in `BEGIN IMMEDIATE`, which acquires the write lock up front — so the classic
check-then-act races (reserve the last item, consume a reservation twice, approve a
work order while it is being cancelled) cannot interleave. Optimistic concurrency
is layered on top for user-driven updates: `work_orders.version` is incremented on
every transition and a stale `If-Match`-style version in the body yields 409.

Idempotency keys (`Idempotency-Key` header, required on receipts, adjustments,
transfers, reservations and releases) are stored in `idempotency_keys` with the
response payload; a replay inside the write lock returns the original response
instead of executing twice.

## Realtime

`GET /api/stream` (SSE) sends `hello` then domain events:
`incident.created/updated`, `workorder.created/updated`, `asset.updated/deleted`,
`alert.created`, `receipt`, `adjustment`, `transfer`, `reserve`, `release`,
`consume`, `org.users_changed`, `region`, `site`, `building`, `warehouse`.
Events carry only ids and the changed status — the client refetches the list/detail
it is viewing (`useApiData` keys on a `dataVersion` counter), which keeps the
server simple and avoids leaking cross-permission payloads through the stream.
A permission filter per subscriber means an engineer's stream never carries events
they are not allowed to read.

## Durable jobs

Kinds: `sla_scan` (evaluate deadlines, pause/resume clocks, raise breaches and
escalations), `session_purge` (expired sessions), `escalation_notify` (raise alerts
for breached SLAs). The runner claims a job with a single UPDATE, executes it with
the injected clock, records the outcome; on failure `attempts++`, `next_run_at`
pushed out exponentially (`base * 2^attempts`, capped), and after `max_attempts`
the job moves to `dead` with the last error. On boot, jobs left `running` by a
crash (stale claim) are returned to `queued`.

## Testing strategy

- **unit** — state machines, scoring, dedupe keys, redaction, pagination math.
- **integration** — real SQLite files in `tests/integration`, full HTTP surface via
  Fastify `inject` and real sockets: tenancy isolation, RBAC matrix, every state
  machine, inventory invariants, SLA pause/resume, job queue with ManualClock.
- **concurrency** — final-item race, idempotent replay race, WO OCC race, double
  worker claim, concurrent transitions; plus `scripts/race-and-restart.ts` across
  two OS processes including a kill/restart.
- **security** — CSRF, rate limiting, mass assignment, redaction of secrets in
  audit, cross-org probing, permission enforcement on every route.
- **e2e** — `tests/e2e/run-all.mjs` drives system Chrome through the full
  lifecycle (login → incident → WO → assignment → reservation → completion →
  approval → resolution) on a copy of the demo DB, asserting UI state and
  capturing 20+ screenshots, and fails on any unexpected console error.