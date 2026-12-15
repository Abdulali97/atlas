-- ATLAS initial schema.
-- Every tenant-scoped table carries org_id and every scoped query filters on it
-- (enforced again in the service layer). CHECK constraints encode domain invariants.

-- ============ Identity & tenancy ============

CREATE TABLE organizations (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,
  created_at  INTEGER NOT NULL
);

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,             -- scrypt$N$r$p$salt$hash (never plaintext)
  created_at    INTEGER NOT NULL,
  disabled      INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0,1))
);

-- Roles: admin | ops_manager | dispatcher | engineer | inventory_manager | auditor
CREATE TABLE memberships (
  org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('admin','ops_manager','dispatcher','engineer','inventory_manager','auditor')),
  region_id  TEXT,                          -- optional home region for dispatch affinity
  created_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX idx_memberships_user ON memberships(user_id);

CREATE TABLE org_sequences (
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name   TEXT NOT NULL,
  value  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, name)
);

-- Sessions store only a hash of the opaque token (cookie value).
CREATE TABLE sessions (
  id           TEXT PRIMARY KEY,            -- sha256(token)
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  csrf_token   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,            -- absolute deadline
  revoked_at   INTEGER                      -- set on logout / invalidation
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

CREATE TABLE login_attempts (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  email    TEXT NOT NULL,
  ip       TEXT NOT NULL,
  at       INTEGER NOT NULL,
  success  INTEGER NOT NULL CHECK (success IN (0,1))
);
CREATE INDEX idx_login_attempts ON login_attempts(email, at);

-- Idempotency keys for POST endpoints (inventory, work orders, ...).
CREATE TABLE idempotency_keys (
  org_id          TEXT NOT NULL,
  scope           TEXT NOT NULL,
  key             TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  request_hash    TEXT NOT NULL,
  response_status INTEGER,
  response_body   TEXT,
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (org_id, scope, key)
);

-- ============ Infrastructure hierarchy ============

CREATE TABLE regions (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  code       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, code)
);

CREATE TABLE sites (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  region_id  TEXT NOT NULL REFERENCES regions(id),
  name       TEXT NOT NULL,
  code       TEXT NOT NULL,
  address    TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, code)
);
CREATE INDEX idx_sites_region ON sites(region_id);

CREATE TABLE buildings (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  site_id    TEXT NOT NULL REFERENCES sites(id),
  name       TEXT NOT NULL,
  code       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (site_id, code)
);

-- Categories of infrastructure assets we manage.
CREATE TABLE assets (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  site_id       TEXT NOT NULL REFERENCES sites(id),
  building_id   TEXT REFERENCES buildings(id),
  name          TEXT NOT NULL,
  category      TEXT NOT NULL CHECK (category IN
                ('generator','ups','battery_bank','solar_inverter','hvac','chiller','router','switch','fiber_termination','tower','antenna','sensor','pump','rectifier','fuel_tank','other')),
  serial        TEXT,
  status        TEXT NOT NULL DEFAULT 'operational' CHECK (status IN
                ('operational','degraded','maintenance','down','decommissioned')),
  criticality   TEXT NOT NULL DEFAULT 'medium' CHECK (criticality IN ('low','medium','high','critical')),
  owner_user_id TEXT REFERENCES users(id),
  firmware      TEXT,
  commissioned_at INTEGER,
  last_maintenance_at INTEGER,
  notes         TEXT,
  version       INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (org_id, serial)
);
CREATE INDEX idx_assets_org_status ON assets(org_id, status);
CREATE INDEX idx_assets_site ON assets(site_id);
CREATE INDEX idx_assets_category ON assets(org_id, category);

-- asset_id DEPENDS ON depends_on_asset_id (asset_id needs the other to run).
CREATE TABLE asset_dependencies (
  org_id             TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  asset_id           TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  depends_on_asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  dependency_type    TEXT NOT NULL DEFAULT 'powers' CHECK (dependency_type IN
                     ('powers','cools','connects_to','monitors','mounts','feeds')),
  created_at         INTEGER NOT NULL,
  PRIMARY KEY (asset_id, depends_on_asset_id, dependency_type),
  CHECK (asset_id <> depends_on_asset_id)
);
CREATE INDEX idx_asset_deps_downstream ON asset_dependencies(depends_on_asset_id);

CREATE TABLE maintenance_records (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  asset_id     TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  user_id      TEXT REFERENCES users(id),
  kind         TEXT NOT NULL CHECK (kind IN ('preventive','corrective','inspection','upgrade')),
  performed_at INTEGER NOT NULL,
  notes        TEXT,
  cost_cents   INTEGER CHECK (cost_cents IS NULL OR cost_cents >= 0),
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_maintenance_asset ON maintenance_records(org_id, asset_id, performed_at DESC);

-- ============ Incidents ============

CREATE TABLE incidents (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  number        TEXT NOT NULL,
  title         TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  severity      TEXT NOT NULL CHECK (severity IN ('sev1','sev2','sev3','sev4')),
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN
                ('open','acknowledged','investigating','mitigated','resolved','closed')),
  asset_id      TEXT REFERENCES assets(id),
  site_id       TEXT REFERENCES sites(id),
  region_id     TEXT REFERENCES regions(id),
  reporter_id   TEXT REFERENCES users(id),
  owner_id      TEXT REFERENCES users(id),
  escalated     INTEGER NOT NULL DEFAULT 0 CHECK (escalated IN (0,1)),
  escalation_level INTEGER NOT NULL DEFAULT 0 CHECK (escalation_level BETWEEN 0 AND 3),
  sla_policy_id TEXT,
  dedupe_key    TEXT,
  duplicate_of  TEXT REFERENCES incidents(id),
  resolution_summary TEXT,
  acknowledged_at INTEGER,
  resolved_at   INTEGER,
  closed_at     INTEGER,
  version       INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (org_id, number),
  UNIQUE (org_id, dedupe_key)
);
CREATE INDEX idx_incidents_org_status ON incidents(org_id, status);
CREATE INDEX idx_incidents_org_sev ON incidents(org_id, severity);
CREATE INDEX idx_incidents_site ON incidents(org_id, site_id);
CREATE INDEX idx_incidents_created ON incidents(org_id, created_at DESC);

CREATE TABLE incident_assets (
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  asset_id    TEXT NOT NULL REFERENCES assets(id),
  PRIMARY KEY (incident_id, asset_id)
);

-- Timeline: every event on an incident (status changes, comments, assignments,
-- escalations, work orders, resolutions). payload is JSON.
CREATE TABLE incident_events (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  type        TEXT NOT NULL CHECK (type IN
              ('created','status_changed','comment','assigned','unassigned','escalated',
               'deescalated','severity_changed','resolved','reopened','closed',
               'workorder_created','duplicate_linked','sla_note')),
  actor_id    TEXT REFERENCES users(id),
  payload     TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_incident_events ON incident_events(org_id, incident_id, created_at);

-- ============ Work orders ============

CREATE TABLE work_orders (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  number        TEXT NOT NULL,
  incident_id   TEXT REFERENCES incidents(id),
  asset_id      TEXT REFERENCES assets(id),
  site_id       TEXT REFERENCES sites(id),
  region_id     TEXT REFERENCES regions(id),
  title         TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
                ('draft','assigned','scheduled','in_progress','completed','approved','rejected','cancelled')),
  priority      TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
  assignee_id   TEXT REFERENCES users(id),
  requested_by_id TEXT REFERENCES users(id),
  approved_by_id   TEXT REFERENCES users(id),
  scheduled_start INTEGER,
  scheduled_end   INTEGER,
  due_at        INTEGER,
  started_at    INTEGER,
  completed_at  INTEGER,
  decided_at    INTEGER,
  completion_notes TEXT,
  rejection_reason  TEXT,
  cancellation_reason TEXT,
  version       INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (org_id, number)
);
CREATE INDEX idx_wo_org_status ON work_orders(org_id, status);
CREATE INDEX idx_wo_assignee ON work_orders(org_id, assignee_id);
CREATE INDEX idx_wo_incident ON work_orders(org_id, incident_id);
CREATE INDEX idx_wo_due ON work_orders(org_id, due_at);

CREATE TABLE work_order_checklist (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  work_order_id TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL,
  label         TEXT NOT NULL,
  done          INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0,1)),
  done_by_id    TEXT REFERENCES users(id),
  done_at       INTEGER,
  created_at    INTEGER NOT NULL,
  UNIQUE (work_order_id, position)
);

CREATE TABLE work_order_status_history (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  work_order_id TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  from_status   TEXT,
  to_status     TEXT NOT NULL,
  actor_id      TEXT REFERENCES users(id),
  note          TEXT,
  at            INTEGER NOT NULL
);
CREATE INDEX idx_wo_history ON work_order_status_history(org_id, work_order_id, at);

CREATE TABLE work_order_evidence (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  work_order_id TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('note','photo','document','measurement')),
  label         TEXT NOT NULL,
  data          TEXT NOT NULL,
  created_by_id TEXT REFERENCES users(id),
  created_at    INTEGER NOT NULL
);
CREATE INDEX idx_wo_evidence ON work_order_evidence(org_id, work_order_id);

-- ============ Skills & dispatch ============

CREATE TABLE skills (
  id      TEXT PRIMARY KEY,
  org_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name    TEXT NOT NULL,
  UNIQUE (org_id, name)
);

CREATE TABLE user_skills (
  org_id   TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  level    INTEGER NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 5),
  PRIMARY KEY (user_id, skill_id)
);

-- Skills required by a work order (drives assignment recommendations).
CREATE TABLE work_order_required_skills (
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  work_order_id TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  skill_id      TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  PRIMARY KEY (work_order_id, skill_id)
);
CREATE INDEX idx_wo_skills ON work_order_required_skills(org_id, skill_id);

-- Weekly availability pattern (weekday 0=Sunday..6=Saturday).
CREATE TABLE availability (
  org_id   TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  weekday  INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0,1)),
  PRIMARY KEY (user_id, weekday)
);

CREATE TABLE time_off (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  start_at   INTEGER NOT NULL,
  end_at     INTEGER NOT NULL,
  reason     TEXT,
  created_at INTEGER NOT NULL,
  CHECK (end_at > start_at)
);
CREATE INDEX idx_time_off ON time_off(org_id, user_id, start_at, end_at);

-- ============ Inventory ============

CREATE TABLE warehouses (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  code       TEXT NOT NULL,
  region_id  TEXT REFERENCES regions(id),
  address    TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, code)
);

CREATE TABLE products (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  sku           TEXT NOT NULL,
  name          TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT 'general',
  unit          TEXT NOT NULL DEFAULT 'pcs',
  reorder_point INTEGER NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  unit_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_cents >= 0),
  created_at    INTEGER NOT NULL,
  UNIQUE (org_id, sku)
);

-- Stock levels: on_hand >= 0, reserved >= 0, reserved <= on_hand (=> available >= 0).
CREATE TABLE stock_levels (
  org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  product_id   TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  on_hand      INTEGER NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved     INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (warehouse_id, product_id),
  CHECK (reserved <= on_hand)
);
CREATE INDEX idx_stock_org ON stock_levels(org_id);

-- Reservation lifecycle: active -> consumed | released. A reservation can never
-- be consumed or released twice (status-guarded UPDATEs) and one active
-- reservation per (work order, warehouse, product).
CREATE TABLE inventory_reservations (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  work_order_id TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  warehouse_id  TEXT NOT NULL REFERENCES warehouses(id),
  product_id    TEXT NOT NULL REFERENCES products(id),
  qty           INTEGER NOT NULL CHECK (qty > 0),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','consumed','released')),
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  decided_at    INTEGER
);
CREATE UNIQUE INDEX idx_reservations_active
  ON inventory_reservations(work_order_id, warehouse_id, product_id)
  WHERE status = 'active';
CREATE INDEX idx_reservations_org ON inventory_reservations(org_id, status);

-- Immutable ledger. Every mutation of stock_levels writes exactly one movement
-- row; on_hand_delta / reserved_delta are signed. transfer_id groups the two
-- legs of an atomic inter-warehouse transfer. idempotency_key (partial unique)
-- makes retried requests safe.
CREATE TABLE inventory_movements (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  warehouse_id     TEXT NOT NULL REFERENCES warehouses(id),
  product_id       TEXT NOT NULL REFERENCES products(id),
  kind             TEXT NOT NULL CHECK (kind IN
                   ('receipt','issue','transfer_in','transfer_out','adjustment',
                    'reserve','reserve_release','reserve_consume')),
  on_hand_delta    INTEGER NOT NULL DEFAULT 0,
  reserved_delta   INTEGER NOT NULL DEFAULT 0,
  transfer_id      TEXT,
  reservation_id   TEXT,
  work_order_id    TEXT,
  idempotency_key  TEXT,
  reason           TEXT,
  actor_id         TEXT REFERENCES users(id),
  created_at       INTEGER NOT NULL,
  CHECK (on_hand_delta <> 0 OR reserved_delta <> 0 OR kind IN ('reserve','reserve_release'))
);
CREATE INDEX idx_movements_org ON inventory_movements(org_id, created_at DESC);
CREATE INDEX idx_movements_warehouse ON inventory_movements(org_id, warehouse_id, product_id);
CREATE UNIQUE INDEX idx_movements_idempotency
  ON inventory_movements(org_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE inventory_alerts (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  product_id   TEXT NOT NULL REFERENCES products(id),
  kind         TEXT NOT NULL DEFAULT 'low_stock',
  message      TEXT NOT NULL,
  resolved     INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0,1)),
  created_at   INTEGER NOT NULL,
  resolved_at  INTEGER
);
CREATE INDEX idx_alerts_org ON inventory_alerts(org_id, resolved);

-- Generic alerts (incident escalations, system notices)
CREATE TABLE alerts (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,
  message       TEXT NOT NULL DEFAULT '',
  resource_type TEXT,
  resource_id   TEXT,
  resolved      INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0,1)),
  resolved_at   INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX idx_alert_org ON alerts(org_id, resolved, created_at DESC);

-- ============ SLA ============

CREATE TABLE sla_policies (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  severity        TEXT NOT NULL CHECK (severity IN ('sev1','sev2','sev3','sev4')),
  ack_minutes     INTEGER NOT NULL CHECK (ack_minutes > 0),
  resolve_minutes INTEGER NOT NULL CHECK (resolve_minutes > 0),
  pause_allowed   INTEGER NOT NULL DEFAULT 1 CHECK (pause_allowed IN (0,1)),
  pause_on_status TEXT NOT NULL DEFAULT 'mitigated' CHECK (pause_on_status IN ('mitigated','investigating')),
  escalation_minutes INTEGER NOT NULL DEFAULT 60 CHECK (escalation_minutes > 0),
  UNIQUE (org_id, severity)
);

-- Per-incident SLA tracking. Paused time accumulates into paused_accum_ms and
-- is excluded from deadline computation.
CREATE TABLE incident_sla (
  incident_id      TEXT PRIMARY KEY REFERENCES incidents(id) ON DELETE CASCADE,
  org_id           TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- NULL when the incident runs on built-in default policy (no org policy row yet)
  policy_id        TEXT REFERENCES sla_policies(id),
  ack_due_at       INTEGER NOT NULL,
  resolve_due_at   INTEGER NOT NULL,
  ack_state        TEXT NOT NULL DEFAULT 'pending' CHECK (ack_state IN ('pending','met','breached')),
  resolve_state    TEXT NOT NULL DEFAULT 'pending' CHECK (resolve_state IN ('pending','met','breached','paused')),
  paused_at        INTEGER,
  pause_reason     TEXT,
  paused_accum_ms  INTEGER NOT NULL DEFAULT 0 CHECK (paused_accum_ms >= 0),
  ack_at           INTEGER,
  resolved_at      INTEGER,
  ack_breached_at  INTEGER,
  resolve_breached_at INTEGER,
  escalation_level INTEGER NOT NULL DEFAULT 0 CHECK (escalation_level BETWEEN 0 AND 3),
  updated_at       INTEGER NOT NULL
);
CREATE INDEX idx_sla_org ON incident_sla(org_id, resolve_state);

-- ============ Durable jobs ============

CREATE TABLE jobs (
  id           TEXT PRIMARY KEY,
  org_id       TEXT,                       -- NULL for system-wide jobs
  type         TEXT NOT NULL,
  payload      TEXT NOT NULL DEFAULT '{}',
  run_at       INTEGER NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
               ('pending','running','succeeded','failed','dead')),
  last_error   TEXT,
  dedupe_key   TEXT,
  locked_by    TEXT,
  locked_at    INTEGER,
  last_run_at  INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_jobs_dedupe ON jobs(dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX idx_jobs_claim ON jobs(status, run_at);

-- ============ Audit ============

CREATE TABLE audit_events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id      TEXT,                      -- NULL for system actors (jobs)
  actor_label   TEXT,                      -- denormalized email/name snapshot
  action        TEXT NOT NULL,             -- e.g. 'incident.status_changed'
  resource_type TEXT NOT NULL,
  resource_id   TEXT NOT NULL,
  before        TEXT,                      -- JSON, redacted
  after         TEXT,                      -- JSON, redacted
  request_id    TEXT,
  ip            TEXT,
  created_at    INTEGER NOT NULL
);
CREATE INDEX idx_audit_org ON audit_events(org_id, created_at DESC);
CREATE INDEX idx_audit_resource ON audit_events(org_id, resource_type, resource_id);