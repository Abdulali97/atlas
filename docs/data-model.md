# ATLAS data model

SQLite (`data/atlas.db`, WAL). One migration (`migrations/001_init.sql`, 36 tables),
applied idempotently at boot. Every domain table carries `org_id TEXT NOT NULL
REFERENCES organizations(id)`; every query is org-scoped in the service layer, and
foreign keys are enforced (`PRAGMA foreign_keys = ON`).

## Identity & tenancy

| Table | Purpose / keys |
|---|---|
| `organizations` | tenant root: id, name, slug, created_at |
| `users` | id, email (UNIQUE), name, password_hash (scrypt), disabled, created_at. Passwords are never stored in plaintext and never appear in audit rows |
| `memberships` | (user_id, org_id, role, UNIQUE(user,org)) — the RBAC binding; a user may belong to several orgs |
| `sessions` | id = SHA-256(session token), user_id, org_id (active org), csrf_token (per-session double-submit value, compared in constant time), created_at, last_seen_at, expires_at, revoked_at. The cookie holds the opaque session token; the CSRF token is returned at login and must be echoed in `x-csrf-token` on writes |
| `login_attempts` | (ip, email-window) counters for the rate limiter |
| `idempotency_keys` | (org_id, key, UNIQUE) + request fingerprint + stored response; replays return the original response |
| `org_sequences` | (org_id, name, value) — per-org monotonic counters behind `INC-…` / `WO-…` numbering |

## Asset hierarchy

`regions` → `sites` → `buildings` → `assets` (each `org_id`-scoped, parent FK
`ON DELETE RESTRICT`-style guards in the service layer). `assets` additionally
carry `status` (operational/degraded/down/maintenance), `category`, `criticality`,
and optional warehouse binding.

- `asset_dependencies` — directed edges (asset_id → depends_on_asset_id, UNIQUE).
  The service rejects any edge that would create a cycle (DFS over the org graph)
  and rejects self-dependencies; deleting an asset removes its edges.
- `maintenance_records` — logged maintenance per asset (kind, notes, performed_by, at).

## Incidents

`incidents`: id, org_id, number, title, description, severity (sev1–sev4), status,
asset_id/site_id/region_id (denormalized location for fast scoping), reporter_id,
owner_id, escalated, escalation_level (0–3), sla_policy_id, dedupe_key,
duplicate_of, resolution_summary, acknowledged_at, resolved_at, closed_at,
created_at, updated_at.

- Status machine (enforced in `src/state/incident.ts` and re-checked in SQL):
  `open → acknowledged|investigating`, `acknowledged → investigating|mitigated`,
  `investigating → mitigated`, `mitigated → resolved|investigating`,
  `resolved → closed|open` (reopen), `closed → open` (reopen). Reopen requires a
  justification note; resolve requires a resolution summary.
- `incident_assets` — many-to-many affected assets.
- `incident_events` — the timeline: (incident_id, kind, actor_id, payload JSON, at).
  Kinds: created, status_changed, comment, assigned, escalated, deescalated,
  workorder_created, sla_breached, …
- **Dedupe**: a normalized signature (org + asset/site + severity + title shape)
  produces `dedupe_key`; a second incident matching an *open* one is linked via
  `duplicate_of` and flagged rather than silently created. `UNIQUE(org_id, dedupe_key)`
  holds only for claimed keys; duplicates store NULL so the constraint never blocks
  recording them. Closing releases the claim.

## Work orders

`work_orders`: id, org_id, number, incident_id, asset_id, site_id, region_id, title,
description, status, priority, assignee_id, requested_by_id, approved_by_id,
scheduled_start/end, due_at, started_at, completed_at, decided_at,
completion_notes, rejection_reason, cancellation_reason, **version** (optimistic
concurrency), created_at, updated_at.

- Status machine: `draft → assigned|cancelled`, `assigned → scheduled|in_progress|cancelled`,
  `scheduled → in_progress|assigned|cancelled`, `in_progress → completed|cancelled`,
  `completed → approved|rejected`, `rejected → assigned|in_progress|cancelled`.
  `approved` and `cancelled` are terminal.
- **Separation of duties**: the assignee may not approve or reject their own work
  order, and only the assignee (or a dispatcher/admin with assign rights) may move
  it through execution states. Enforced in the service, not the UI.
- `work_order_checklist` — ordered steps (position, label, done, done_by_id, done_at).
- `work_order_status_history` — immutable audit of every transition (from, to, actor, note, at).
- `work_order_evidence` — attachments/links (kind: photo/document/note, label, ref).
- `work_order_required_skills` + `skills` + `user_skills` — skill coverage drives
  the deterministic engineer recommendations (`services/dispatch.ts`: skill match,
  live load, on-call/availability, distance-free factors, each with explicit points).

## Scheduling

- `availability` — (user_id, weekday, available) weekly pattern per org member.
- `time_off` — (user_id, from, to, reason) absence windows; recommendations and the
  schedule screen subtract them.

## Inventory

- `warehouses`, `products` (sku UNIQUE per org, name, unit, reorder_point).
- `stock_levels` — PK (warehouse_id, product_id); `on_hand`, `reserved`, and the
  database-level invariants `on_hand >= 0`, `reserved >= 0`, `reserved <= on_hand`.
- `inventory_reservations` — lifecycle `active → consumed | released`, status-guarded
  UPDATEs so a reservation can never be decided twice; partial unique index allows
  only one **active** reservation per (work order, warehouse, product).
- `inventory_movements` — the immutable ledger: one row per stock effect with
  `kind` (receipt, issue, transfer_in, transfer_out, adjustment, reserve,
  reserve_release, reserve_consume), `on_hand_delta`, `reserved_delta`,
  `transfer_id` (pairs the two halves of a transfer), `reservation_id`,
  `work_order_id`, `idempotency_key`, `reason`, `at`. Stock levels are only ever
  changed by applying a movement in the same transaction.
- `inventory_alerts` — low-stock / over-reservation alerts raised by the SLA/stock scan.

Invariants guaranteed under concurrency (see `tests/concurrency/`):
no negative stock, no over-reservation, no double consume, and for the final unit
of stock exactly one of two concurrent reservations succeeds.

## SLA

- `sla_policies` — one row per (org, severity): ack_minutes, resolve_minutes,
  escalation ladder levels.
- `incident_sla` — 1:1 with incidents: ack_due_at, resolve_due_at,
  ack_state (pending/met/breached), resolve_state (pending/met/breached/paused),
  paused_at, pause_reason, paused_accum_ms (total paused time, subtracted from
  elapsed), ack_at, resolved_at, breach timestamps. The clock pauses when an
  incident enters `mitigated` (waiting on parts/external) and resumes on the way
  back; breaches are detected by the `sla_scan` job, which also raises escalations
  and alerts.

## Jobs, alerts, audit

- `jobs` — durable queue: type, payload JSON, run_at, attempts/max_attempts,
  status (pending/running/succeeded/failed/dead), last_error, dedupe_key,
  locked_by/locked_at (claim + stale reclaim), last_run_at.
- `alerts` — generic org-scoped alerts (SLA breach, stock low) surfaced in the UI.
- `audit_events` — append-only: actor_id (NULL for system), actor_label snapshot,
  action, resource_type/id, before/after JSON, request_id, ip, at. **Redaction**
  runs before insert: password/session/secret fields are replaced with `[redacted]`;
  a unit test asserts no audit row ever contains a password hash, session token or
  CSRF token.

## Numbering & sequences

`org_sequences` holds one counter per (org, kind). The seed initializes them to
`MAX(existing)` so seeded `INC-…`/`WO-…` numbers never collide with runtime ones —
a mismatch here once produced `UNIQUE constraint failed: work_orders.org_id,
work_orders.number`; the seed now writes the same key (`work_order`) the service
reads, and `scripts/verify-seed.sh` checks it.