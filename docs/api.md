# ATLAS API guide

Base URL: `http://127.0.0.1:3000`. Machine-readable spec: `docs/openapi.yaml`.

## Conventions

- **Auth**: cookie session (`atlas_session`, HttpOnly, SameSite=Lax) obtained from
  `POST /api/auth/login`. Every response that opens or changes a session returns a
  `csrfToken`; send it back as `x-csrf-token` on **all** mutating requests.
- **Errors**: one envelope everywhere —
  `{ "error": { "code": "conflict", "message": "…", "requestId": "req-42", "details?": … } }`
  with the matching HTTP status. `requestId` correlates with server logs and audit rows.
- **Pagination**: list endpoints accept `limit` (default 20, **max 200**) and `offset`;
  paginated responses are `{ rows, total, limit, offset }`. A few small, inherently
  bounded collections (regions, sites, buildings, warehouses, skills, users,
  availability, time-off) return bare arrays.
- **Validation**: request bodies and queries are zod-validated in **strict** mode —
  unknown fields are rejected with 400 (mass-assignment protection). Handlers never
  spread request bodies into SQL.
- **Idempotency**: `Idempotency-Key` header is **required** on stock receipts,
  adjustments, transfers, reservations and releases. Replaying a key returns the
  original response (200) without re-executing.
- **Concurrency**: work-order transitions accept an optional `version` for optimistic
  locking; a stale version yields 409.
- **Realtime**: `GET /api/stream` — SSE, permission-scoped per connection.
- **Request IDs**: every request gets `req-…`; echoed in errors and stored on audit rows.

## Roles & permissions

Six roles: `admin`, `ops_manager`, `dispatcher`, `engineer`, `inventory_manager`, `auditor`.
Permissions are checked server-side on every route; the UI mirrors them for navigation
and buttons but is never the enforcement point. Highlights:

- `engineer`: read org/assets/incidents, read+execute work orders, read inventory.
  No analytics, no user directory, no approvals.
- `admin`: everything, including user management and job inspection.
- `auditor`: read-only across the whole org — members, assets, incidents, work
  orders, inventory, SLA, audit and analytics; every mutating route rejects them.
- Separation of duties: assignees cannot approve/reject their own work orders;
  engineers transition only their own work orders.

## Endpoint catalogue

### Auth & session
| Method & path | Permission | Notes |
|---|---|---|
| POST `/api/auth/register` | public | first-run org creation; rate limited |
| POST `/api/auth/login` | public | rate limited (window/max per config); returns csrfToken |
| POST `/api/auth/logout` | session | destroys session |
| GET `/api/auth/me` | session | profile, orgs, active org, permissions |
| POST `/api/auth/switch-org` | session | changes active org on the session |
| PUT `/api/auth/password` | session | change own password (current required) |
| GET `/api/auth/permissions` | session | effective permission list |

### Org structure & assets
| Method & path | Permission | Notes |
|---|---|---|
| GET/POST `/api/regions` `/api/sites` `/api/buildings` `/api/warehouses` | read / write | hierarchy roots |
| GET `/api/assets` | assets:read | filterable (site, building, status, category, search), paginated |
| GET/PATCH/DELETE `/api/assets/:id` | read / write | PATCH is field-whitelisted |
| GET `/api/assets/:id/graph` | assets:read | dependency subgraph for the explorer |
| POST `/api/assets` | assets:write | create |
| POST `/api/assets/:id/dependencies` | assets:write | cycle-rejected |
| DELETE `/api/assets/:id/dependencies` | assets:write | remove edge |
| POST `/api/assets/:id/maintenance` | assets:write | log maintenance record |

### Incidents
| Method & path | Permission | Notes |
|---|---|---|
| GET `/api/incidents` | incidents:read | filters: status, severity, search, pagination |
| GET `/api/incidents/:id` | incidents:read | detail + timeline + linked WOs + SLA |
| GET `/api/incidents/summary` | incidents:read | counts by status/severity for KPI tiles |
| POST `/api/incidents` | incidents:write | creates; deterministic dedupe flags duplicates |
| PATCH `/api/incidents/:id` | incidents:triage | title/description/owner whitelist |
| POST `/api/incidents/:id/transitions` | per target | body `{to, note?, resolutionSummary?}`; state machine + reopen/resolve rules |
| POST `/api/incidents/:id/comments` | incidents:read+ | append timeline comment |
| POST `/api/incidents/:id/assign` | incidents:triage | set/clear owner |
| POST `/api/incidents/:id/escalations` | incidents:triage | level 0–3, reason required for >0 |
| POST `/api/incidents/:id/work-orders` | workorders:write | create WO linked to the incident |
| GET `/api/sla/incidents/:id` | incidents:read | SLA clocks for one incident |

### Work orders
| Method & path | Permission | Notes |
|---|---|---|
| GET `/api/work-orders` | workorders:read | engineers see only their own |
| GET `/api/work-orders/:id` | workorders:read | detail incl. checklist, evidence, reservations, history |
| POST `/api/work-orders` | workorders:write | standalone WO |
| PATCH `/api/work-orders/:id` | workorders:write | scheduling/field whitelist |
| POST `/api/work-orders/:id/transitions` | per target | state machine + version OCC + separation of duties |
| POST `/api/work-orders/:id/assign` | workorders:assign | assign/reassign engineer |
| GET `/api/work-orders/:id/recommendations` | workorders:assign | deterministic scored candidates with factors |
| POST/DELETE `/api/work-orders/:id/checklist[/:itemId]` | workorders:execute | add/remove steps |
| PATCH `/api/work-orders/:id/checklist/:itemId` | workorders:execute | tick/untick a step |
| POST `/api/work-orders/:id/evidence` | workorders:execute | attach evidence |
| POST `/api/work-orders/:id/reservations` | inventory:write | idempotency-keyed reservation lines |

### Inventory
| Method & path | Permission | Notes |
|---|---|---|
| GET `/api/products` | inventory:read | paginated |
| POST `/api/products` | inventory:write | create product |
| GET `/api/stock` | inventory:read | on-hand/reserved/available per warehouse+product |
| GET `/api/stock/movements` | inventory:read | ledger, filterable (kind, warehouse, product, transferId) |
| POST `/api/stock/receipts` | inventory:write | idempotency-keyed |
| POST `/api/stock/adjustments` | inventory:write | idempotency-keyed; audited before/after |
| POST `/api/stock/transfers` | inventory:write | atomic two-sided move, paired ledger rows |
| GET `/api/inventory/alerts` | inventory:read | `{low_stock, alerts}` |
| POST `/api/inventory/scan` | inventory:write | recompute low-stock alerts |
| GET `/api/reservations` | inventory:read | all reservations, filterable by status/WO |
| POST `/api/reservations/:id/consume` | workorders:execute | idempotency-keyed; status-guarded |
| POST `/api/reservations/:id/release` | inventory:write | idempotency-keyed |

### SLA
| Method & path | Permission | Notes |
|---|---|---|
| GET `/api/sla/board` | incidents:read | `{rows,total,limit,offset,stats}` bucketed watchlist |
| GET/PUT `/api/admin/sla-policies/:severity` | users:read / sla:write | per-severity ack/resolve targets + ladder |

### Admin, jobs, users
| Method & path | Permission | Notes |
|---|---|---|
| GET `/api/admin/overview` | users:read | org counters for the admin screen |
| GET `/api/admin/users` | users:read | bare array of members |
| POST `/api/admin/users` | users:write | invite member (password policy enforced) |
| PATCH `/api/admin/users/:id` | users:write | disable/enable (revokes sessions), role change |
| DELETE `/api/admin/users/:id/membership` | users:write | remove from org |
| GET/PUT `/api/admin/users/:id/availability` | users:read / users:write | weekly pattern |
| GET/POST `/api/admin/users/:id/time-off` | users:read / users:write | absence windows |
| GET/POST `/api/admin/skills`; PUT `/api/admin/users/:id/skills` | users:read / users:write | skill catalog & per-user levels |
| GET `/api/admin/jobs` | users:read | `{stats, dead, recent}` queue health |
| DELETE `/api/admin/sessions` | users:write | revoke a user's sessions |

### Audit & analytics
| Method & path | Permission | Notes |
|---|---|---|
| GET `/api/audit` | audit:read | paginated, filterable (action, actor, resource, range) |
| GET `/api/audit/actions` | audit:read | distinct action names for filters |
| GET `/api/audit/export.csv` | audit:read | CSV download |
| GET `/api/analytics/overview` | analytics:read | KPI bundle |
| GET `/api/analytics/export.csv?metric=…` | analytics:read | metric ∈ open_incidents, mta, mttr, sla, backlog, engineers, inventory, assets, trend |

### Realtime
| Method & path | Permission | Notes |
|---|---|---|
| GET `/api/stream` | session | SSE; events filtered to the subscriber's org + permissions |

## SSE event names

`incident.created`, `incident.updated`, `workorder.created`, `workorder.updated`,
`asset.updated`, `asset.deleted`, `alert.created`, `receipt`, `adjustment`,
`transfer`, `reserve`, `release`, `consume`, `org.users_changed`, `region`,
`site`, `building`, `warehouse`.