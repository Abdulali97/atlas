# ATLAS — multi-tenant infrastructure & field operations platform

ATLAS is a self-contained operations control center for organizations that maintain
physical infrastructure: regions → sites → buildings → equipment, the incidents that
affect them, the work orders dispatched to fix them, the spare parts reserved to do it,
the SLA clocks ticking over both, and the audit trail proving who did what.

Everything runs locally: one Node.js process, one SQLite file, no Docker, no cloud,
no external services.

## Stack

| Layer | Choice |
|---|---|
| Runtime | Node.js ≥ 24 (native TypeScript type-stripping, no build step for the server) |
| Server | Fastify 5, `node:sqlite` (WAL, real transactions), zod v3 request validation |
| Frontend | React 19 + Vite 7 + react-router-dom 7, hand-rolled SVG charts, no UI kit |
| Realtime | Server-Sent Events (`/api/stream`), permission-scoped per connection |
| Tests | vitest (unit / integration / concurrency / security), playwright-core + system Chrome for E2E |
| Storage | SQLite at `data/atlas.db` (WAL mode, `BEGIN IMMEDIATE` write transactions) |

## Quick start

```bash
npm install            # dependencies (already vendored in this workspace)
npm run build          # production client bundle → client/dist
npm run reset          # recreate data/atlas.db with the deterministic demo seed
npm start              # serve API + SPA on http://127.0.0.1:3000
```

Open http://127.0.0.1:3000 and sign in with any demo account below.

For development with hot reload: `npm run dev` (server) and `npm run dev --prefix client`
is not needed — the Vite dev server is started with `npx vite --config client/vite.config.ts`
and proxies `/api` to port 3000.

### Demo credentials (local-only, documented by design)

All demo passwords are `DemoPass123`. Two organizations are seeded:
**Acme Facilities** (`@acme.test`) and **Globex Energy** (`@globex.test`).

| Role | Acme | Globex |
|---|---|---|
| Admin | `boss@acme.test` | `boss@globex.test` |
| Ops manager | `ops@acme.test` | `ops@globex.test` |
| Dispatcher | `dispatch@acme.test` | `dispatch@globex.test` |
| Engineer | `eng1@acme.test`, `eng2@acme.test` | `eng1@globex.test`, `eng2@globex.test` |
| Inventory manager | `inv@acme.test` | `inv@globex.test` |
| Auditor | `audit@acme.test` | `audit@globex.test` |

The seed is deterministic: re-running `npm run seed` reproduces the same data
(60 assets, 32 incidents, 52 work orders, 32 products, historical audit events,
breached and paused SLA examples) without duplicating rows. `npm run reset` drops
and recreates the database first.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | server with `--watch` (type-stripped TS, no compile step) |
| `npm run build` | Vite production build of the client into `client/dist` |
| `npm start` | production mode: serves API + built SPA |
| `npm run seed` | (re)apply the deterministic demo seed |
| `npm run reset` | delete the DB, then seed from scratch |
| `npm test` | vitest: unit + integration + concurrency + security (161 tests) |
| `npm run e2e` | Playwright browser suite with screenshots (`tests/e2e/`) |
| `npm run typecheck` | `tsc --noEmit` for server and client |
| `bash scripts/verify-seed.sh` | assert seed volumes and demo-account reachability |
| `node scripts/race-and-restart.ts` | two-process concurrency + restart-recovery check |
| `bash scripts/smoke-ui.sh` | boot server, curl health/SPA/deep links/bundle |

## Configuration

All settings have sane defaults and can be overridden by environment variables
(see `src/config.ts`):

| Env | Default | Meaning |
|---|---|---|
| `PORT` / `HOST` | `3000` / `127.0.0.1` | listen address |
| `ATLAS_DB` | `data/atlas.db` | SQLite file |
| `ATLAS_SESSION_TTL_MS` | `28800000` (8 h) | absolute session lifetime |
| `ATLAS_IDLE_TTL_MS` | `3600000` (1 h) | idle session expiry |
| `ATLAS_LOGIN_WINDOW_MS` / `ATLAS_LOGIN_MAX` | `300000` / `10` | login rate-limit window / max attempts |
| `ATLAS_JOB_POLL_MS` / `ATLAS_JOB_STALE_MS` | `1000` / `60000` | durable job queue poll / stale-claim timeout |
| `NODE_ENV` | `development` | `production` disables verbose error details |

## Project layout

```
src/            server: app bootstrap, config, db, auth/sessions, rbac, routes,
                services (incidents, work orders, inventory, SLA, analytics,
                recommendations, dedupe), state machines, durable job queue,
                realtime SSE, audit, seed
client/         React SPA: pages, components, charts, store, theme system
migrations/     SQL schema (single idempotent init migration)
tests/          unit / integration / concurrency / security (vitest), e2e (Playwright)
scripts/        seed verification, race+restart, UI smoke tests
docs/           architecture, data model, API, OpenAPI, security, analytics
```

## Documentation

- `docs/architecture.md` — process model, module map, request lifecycle, realtime, jobs
- `docs/data-model.md` — every table, its keys, and the invariants it carries
- `docs/api.md` — conventions, auth, pagination, errors, endpoint catalogue
- `docs/openapi.yaml` — machine-readable API specification
- `docs/security.md` — controls implemented, and residual risks stated plainly
- `docs/analytics.md` — exact definitions of every metric and CSV export
- `PROGRESS.md` — milestone history and bug-fix log

## Verification status

- 161 automated tests green (unit, integration on real SQLite files, concurrency, security)
- `scripts/race-and-restart.ts`: two OS processes race for the final stock unit —
  exactly one succeeds — then the server is killed and restarted: data and the job
  queue survive. ALL CHECKS PASSED.
- `npm run e2e`: 32/32 browser checks, screenshots in `tests/e2e/screenshots/`,
  zero console errors across the run.
- `npm run typecheck`: clean for server and client.