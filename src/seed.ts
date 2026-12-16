/**
 * ATLAS deterministic demo seed.
 *
 *   node src/seed.ts           # seed (refuses to duplicate into an existing seed)
 *   node src/seed.ts --reset   # wipe the database file, then seed fresh
 *
 * Two demo organizations, 14 users across all six roles, 50+ assets,
 * 30+ incidents (incl. resolved/closed/breached/escalated/duplicate examples),
 * 50+ work orders across every status, warehouses with a consistent movement
 * ledger, SLA policies, historical audit events and job history.
 *
 * Determinism: a fixed PRNG seed drives all variation; timestamps are anchored
 * to "now" minus fixed offsets, so the shape of the data is identical on every
 * run. Re-running without --reset aborts instead of duplicating.
 *
 * Local-only demo credentials are printed at the end. NEVER reuse in prod.
 */
import path from 'node:path';
import { existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Db, openDb } from './db.ts';
import { newId } from './ids.ts';
import { hashPassword } from './security.ts';
import { DEFAULT_POLICIES } from './services/sla.ts';
import { dedupeFingerprint } from './services/dedupe.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = process.env.ATLAS_DB ?? path.join(repoRoot, 'data', 'atlas.db');

// ---- deterministic PRNG (mulberry32, fixed seed) ----
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20260101);
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)]!;
const int = (min: number, max: number): number => min + Math.floor(rand() * (max - min + 1));
// ---- small helpers ----
function audit(db: Db, e: { orgId: string; actorId: string | null; actorLabel: string; action: string; resourceType: string; resourceId: string; before?: unknown; after?: unknown; at: number }): void {
  db.run(
    `INSERT INTO audit_events (org_id, actor_id, actor_label, action, resource_type, resource_id, before, after, request_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    e.orgId, e.actorId, e.actorLabel, e.action, e.resourceType, e.resourceId,
    e.before === undefined ? null : JSON.stringify(e.before),
    e.after === undefined ? null : JSON.stringify(e.after),
    newId('req'), e.at);
}

interface StockBook { onHand: number; reserved: number }
type Book = Map<string, StockBook>;
const bookKeyOf = (warehouseId: string, productId: string): string => warehouseId + '|' + productId;

/** Apply a ledger movement + keep stock_levels consistent (seed-local invariant). */
function move(db: Db, e: {
  orgId: string; warehouseId: string; productId: string; kind: string;
  onHandDelta?: number; reservedDelta?: number; transferId?: string | null;
  reservationId?: string | null; workOrderId?: string | null; reason?: string | null;
  actorId?: string | null; at: number; key?: string | null; book: Book;
}): void {
  const bk = bookKeyOf(e.warehouseId, e.productId);
  const b = e.book.get(bk) ?? { onHand: 0, reserved: 0 };
  b.onHand += e.onHandDelta ?? 0;
  b.reserved += e.reservedDelta ?? 0;
  if (b.onHand < 0 || b.reserved < 0 || b.reserved > b.onHand) {
    throw new Error('seed invariant violated at ' + bk + ': on_hand=' + b.onHand + ' reserved=' + b.reserved);
  }
  e.book.set(bk, b);
  db.run(
    `INSERT INTO stock_levels (org_id, warehouse_id, product_id, on_hand, reserved, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(warehouse_id, product_id) DO UPDATE SET on_hand = excluded.on_hand, reserved = excluded.reserved, updated_at = excluded.updated_at`,
    e.orgId, e.warehouseId, e.productId, b.onHand, b.reserved, e.at);
  db.run(
    `INSERT INTO inventory_movements (id, org_id, warehouse_id, product_id, kind, on_hand_delta, reserved_delta,
                                      transfer_id, reservation_id, work_order_id, idempotency_key, reason, actor_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    newId('mov'), e.orgId, e.warehouseId, e.productId, e.kind,
    e.onHandDelta ?? 0, e.reservedDelta ?? 0,
    e.transferId ?? null, e.reservationId ?? null, e.workOrderId ?? null,
    e.key ?? null, e.reason ?? null, e.actorId ?? null, e.at);
}
// ---- world model carried through the seed ----
interface UserRec { id: string; email: string; name: string; role: string }
interface SiteRec { id: string; regionId: string; name: string }
interface AssetRec { id: string; siteId: string; category: string; status: string }
interface IncRec { id: string; number: string; orgId: string; severity: string; status: string; assetId: string | null; createdAt: number; ackedAt: number | null; resolvedAt: number | null; closedAt: number | null; policyId: string | null; owner: UserRec | null }
interface WoRec { id: string; number: string; orgId: string; status: string; priority: string; assignee: UserRec | null; assetId: string | null; incidentId: string | null; siteId: string | null; createdAt: number }

const CATEGORIES = ['generator', 'ups', 'battery_bank', 'solar_inverter', 'hvac', 'chiller', 'router', 'switch', 'tower', 'antenna', 'sensor', 'pump', 'rectifier', 'fuel_tank'] as const;
const SEVERITIES = ['sev1', 'sev2', 'sev3', 'sev4'] as const;
const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;

function seedOrg(db: Db, now: number, spec: {
  name: string; slug: string; prefix: string; adminEmail: string;
  policyTighten: boolean; // org 2 gets stricter SLA policies
  passwordHash: string;
}): World & { policyIds: Map<string, string> } {
  const orgId = newId('org');
  const createdAt = now - 60 * DAY;
  db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)', orgId, spec.name, spec.slug, createdAt);
  audit(db, { orgId, actorId: null, actorLabel: spec.adminEmail, action: 'org.registered', resourceType: 'organization', resourceId: orgId, after: { name: spec.name, slug: spec.slug }, at: createdAt });

  // ---- users (all six roles) ----
  const passwordHash = spec.passwordHash;
  const mkUser = (email: string, name: string, role: string, at: number): UserRec => {
    const id = newId('usr');
    db.run('INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, email, name, passwordHash, at);
    db.run('INSERT INTO memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)', orgId, id, role, at);
    audit(db, { orgId, actorId: null, actorLabel: spec.adminEmail, action: 'user.created', resourceType: 'user', resourceId: id, after: { email, name, role }, at });
    return { id, email, name, role };
  };
  const admin = mkUser(spec.adminEmail, `${spec.name} Admin`, 'admin', createdAt + HOUR);
  const ops = mkUser(`ops@${spec.slug}.test`, 'Casey Ops', 'ops_manager', createdAt + 2 * HOUR);
  const dispatcher = mkUser(`dispatch@${spec.slug}.test`, 'Dana Dispatch', 'dispatcher', createdAt + 3 * HOUR);
  const eng1 = mkUser(`eng1@${spec.slug}.test`, 'Eva Engineer', 'engineer', createdAt + 4 * HOUR);
  const eng2 = mkUser(`eng2@${spec.slug}.test`, 'Omar Engineer', 'engineer', createdAt + 5 * HOUR);
  const invMgr = mkUser(`inv@${spec.slug}.test`, 'Ivy Inventory', 'inventory_manager', createdAt + 6 * HOUR);
  const auditor = mkUser(`audit@${spec.slug}.test`, 'Adam Auditor', 'auditor', createdAt + 7 * HOUR);
  const users = [admin, ops, dispatcher, eng1, eng2, invMgr, auditor];
  const engineers = [eng1, eng2];

  // ---- skills ----
  const skillNames = ['diesel', 'electrical', 'hvac', 'networking', 'solar', 'fuel_systems'];
  const skillIds = new Map<string, string>();
  for (const name of skillNames) {
    const id = newId('skl');
    db.run('INSERT INTO skills (id, org_id, name) VALUES (?, ?, ?)', id, orgId, name);
    skillIds.set(name, id);
  }
  const grant = (u: UserRec, name: string, level: number) => {
    db.run('INSERT INTO user_skills (org_id, user_id, skill_id, level) VALUES (?, ?, ?, ?)', orgId, u.id, skillIds.get(name)!, level);
  };
  grant(eng1, 'diesel', 4); grant(eng1, 'electrical', 3); grant(eng1, 'fuel_systems', 3);
  grant(eng2, 'networking', 4); grant(eng2, 'solar', 3); grant(eng2, 'electrical', 2);
  grant(ops, 'electrical', 2); grant(ops, 'hvac', 2);

  // availability: engineers rostered Mon-Fri; eng2 on leave next week
  for (const wd of [1, 2, 3, 4, 5]) {
    db.run('INSERT INTO availability (org_id, user_id, weekday, available) VALUES (?, ?, ?, 1)', orgId, eng1.id, wd);
    db.run('INSERT INTO availability (org_id, user_id, weekday, available) VALUES (?, ?, ?, 1)', orgId, eng2.id, wd);
  }
  db.run('INSERT INTO time_off (id, org_id, user_id, start_at, end_at, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    newId('tvf'), orgId, eng2.id, now + 2 * DAY, now + 7 * DAY, 'Training week', now - DAY);

  // ---- regions / sites / buildings ----
  const regionNames = spec.prefix === 'ACM' ? ['North Region', 'Coastal Region', 'Highlands Region'] : ['Delta Region', 'Metro Region', 'Harbor Region'];
  const regions = regionNames.map((rn, i) => {
    const id = newId('reg');
    db.run('INSERT INTO regions (id, org_id, name, code, created_at) VALUES (?, ?, ?, ?, ?)', id, orgId, rn, `${spec.prefix}-R${i + 1}`, createdAt + DAY);
    return id;
  });
  const sites: SiteRec[] = [];
  regionNames.forEach((rn, i) => {
    for (let s = 0; s < 2; s++) {
      const id = newId('sit');
      const name = `${rn.split(' ')[0]} Site ${s + 1}`;
      db.run('INSERT INTO sites (id, org_id, region_id, name, code, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        id, orgId, regions[i]!, name, `${spec.prefix}-S${i + 1}${s + 1}`, createdAt + DAY + (i * 2 + s) * HOUR);
      sites.push({ id, regionId: String(regions[i]), name });
      const bid = newId('bld');
      db.run('INSERT INTO buildings (id, org_id, site_id, name, code, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        bid, orgId, id, `${name} Main`, `${spec.prefix}-B${i + 1}${s + 1}-M`, createdAt + DAY);
    }
  });
  // ---- assets (30 per org) ----
  const assets: AssetRec[] = [];
  let assetNo = 0;
  for (const site of sites) {
    for (let k = 0; k < 5; k++) {
      assetNo++;
      const category = CATEGORIES[(assetNo - 1) % CATEGORIES.length]!;
      const statusRoll = rand();
      const status = statusRoll < 0.78 ? 'operational' : statusRoll < 0.86 ? 'degraded' : statusRoll < 0.92 ? 'maintenance' : statusRoll < 0.97 ? 'down' : 'decommissioned';
      const criticality = pick(['low', 'medium', 'high', 'critical'] as const);
      const id = newId('ast');
      const name = `${category.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())} ${String(assetNo).padStart(2, '0')}`;
      const serial = `${spec.prefix}-${category.slice(0, 3).toUpperCase()}-${String(assetNo).padStart(4, '0')}`;
      db.run(
        `INSERT INTO assets (id, org_id, site_id, name, category, serial, status, criticality, commissioned_at, last_maintenance_at, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        id, orgId, site.id, name, category, serial, status, criticality,
        createdAt + int(10, 50) * DAY, now - int(1, 30) * DAY, createdAt + 2 * DAY, now - DAY);
      assets.push({ id, siteId: site.id, category, status });
    }
  }

  // ---- dependencies (cycle-free by construction: tank → generator → ups → router) ----
  const depTypes = ['powers', 'powers', 'connects_to'] as const;
  let depCount = 0;
  for (let i = 0; i + 3 < assets.length; i += 7) {
    const chain = [assets[i]!, assets[i + 1]!, assets[i + 2]!];
    for (let c = 0; c < chain.length - 1; c++) {
      db.run(
        'INSERT OR IGNORE INTO asset_dependencies (org_id, asset_id, depends_on_asset_id, dependency_type, created_at) VALUES (?, ?, ?, ?, ?)',
        orgId, chain[c + 1]!.id, chain[c]!.id, depTypes[c % depTypes.length]!, createdAt + 3 * DAY);
      depCount++;
    }
  }
  void depCount;

  // ---- maintenance records ----
  for (const a of assets.slice(0, 10)) {
    db.run(
      'INSERT INTO maintenance_records (id, org_id, asset_id, user_id, kind, performed_at, notes, cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      newId('mnt'), orgId, a.id, eng1.id, pick(['preventive', 'inspection', 'corrective'] as const),
      now - int(2, 40) * DAY, 'Routine service visit.', int(5_000, 90_000), now - int(2, 40) * DAY);
  }

  // ---- SLA policies ----
  const policyIds = new Map<string, string>();
  for (const sev of SEVERITIES) {
    const base = DEFAULT_POLICIES[sev]!;
    const p = spec.policyTighten
      ? { ...base, ackMinutes: Math.max(5, Math.round(base.ackMinutes * 0.5)), resolveMinutes: Math.max(30, Math.round(base.resolveMinutes * 0.75)) }
      : base;
    const id = newId('sla');
    db.run(
      `INSERT INTO sla_policies (id, org_id, severity, ack_minutes, resolve_minutes, pause_allowed, pause_on_status, escalation_minutes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id, orgId, sev, p.ackMinutes, p.resolveMinutes, p.pauseAllowed ? 1 : 0, p.pauseOnStatus, p.escalationMinutes);
    policyIds.set(sev, id);
    audit(db, { orgId, actorId: admin.id, actorLabel: admin.email, action: 'sla_policy.updated', resourceType: 'sla_policy', resourceId: id, after: { severity: sev, ...p }, at: createdAt + DAY });
  }

  return { orgId, users, sites, assets, incidents: [], wos: [], book: new Map(), engineers, policyIds };
}
interface World {
  orgId: string; users: UserRec[]; sites: SiteRec[]; assets: AssetRec[];
  incidents: IncRec[]; wos: WoRec[]; book: Book; engineers: UserRec[];
}

const INCIDENT_TITLES = [
  'Generator fuel starvation', 'UPS on battery, mains lost', 'Cooling loop pressure low',
  'Rectifier fuse blown', 'Solar inverter string fault', 'Router packet loss spike',
  'Battery bank imbalance', 'Fuel leak detected at bund', 'Chiller compressor vibration',
  'Tower beacon dark', 'Sensor array offline', 'Pump cavitation noise',
  'Switch port flap storm', 'HVAC condenser fan failure', 'Antenna alignment drift',
  'Generator start failure', 'Earth fault trip on feeder', 'Fiber termination damage',
] as const;

const STATUS_PLAN: string[] = [
  'open', 'acknowledged', 'investigating', 'mitigated', 'open', 'resolved',
  'closed', 'resolved', 'investigating', 'open', 'closed', 'mitigated',
  'open', 'acknowledged', 'closed', 'open',
];

function seedIncidents(db: Db, now: number, w: World, policyIds: Map<string, string>): void {
  const admin = w.users[0]!;
  const dispatcher = w.users.find((u) => u.role === 'dispatcher')!;
  const ops = w.users.find((u) => u.role === 'ops_manager')!;
  let seq = 0;
  const statuses = STATUS_PLAN;

  for (let i = 0; i < statuses.length; i++) {
    const status = statuses[i]!;
    seq++;
    // the freshest incident is a 5-minute-old sev1 → shows as "at risk" on the SLA board
    const severity = i === 15 ? 'sev1' : SEVERITIES[i % SEVERITIES.length]!;
    const policy = DEFAULT_POLICIES[severity]!;
    // history spread over ~17 days; the last four are recent (minutes/hours)
    const createdAt = i < 12
      ? now - (17 - i) * DAY - int(1, 20) * HOUR
      : i === 15 ? now - 5 * MIN : i === 13 ? now - 10 * MIN : now - int(20, 150) * MIN;
    const title = INCIDENT_TITLES[i % INCIDENT_TITLES.length]!;
    const withAsset = i % 2 === 0;
    const asset = withAsset ? w.assets[(i * 3) % w.assets.length]! : null;
    const site = asset ? w.sites.find((s) => s.id === asset.siteId)! : w.sites[i % w.sites.length]!;
    const id = newId('inc');
    const number = `INC-${String(seq).padStart(4, '0')}`;
    const owner = i % 3 === 0 ? ops : i % 3 === 1 ? dispatcher : null;
    const reporter = i % 2 === 0 ? dispatcher : admin;

    let ackedAt: number | null = null;
    let resolvedAt: number | null = null;
    let closedAt: number | null = null;
    const ackDelay = i === 13 ? int(1, 4) * MIN : int(2, 90) * MIN;
    const resolveDelay = int(3, 40) * HOUR;
    if (status !== 'open') ackedAt = createdAt + ackDelay;
    if (status === 'resolved' || status === 'closed') resolvedAt = createdAt + resolveDelay;
    if (status === 'closed') closedAt = resolvedAt! + int(1, 12) * HOUR;

    // SLA row states
    const ackDue = createdAt + policy.ackMinutes * MIN;
    const resolveDue = createdAt + policy.resolveMinutes * MIN;
    let ackState = 'pending';
    let ackBreachedAt: number | null = null;
    if (ackedAt) {
      const late = ackedAt > ackDue;
      ackState = late ? 'breached' : 'met';
      if (late) ackBreachedAt = ackDue;
    } else if (now > ackDue) {
      ackBreachedAt = ackDue; // scan would flip this to breached
    }
    let resolveState = 'pending';
    let resolveBreachedAt: number | null = null;
    if (resolvedAt) {
      const late = resolvedAt > resolveDue;
      resolveState = late ? 'breached' : 'met';
      if (late) resolveBreachedAt = resolveDue;
    }
    // paused example: mitigated incidents have their SLA clock paused
    const pausedAt = status === 'mitigated' ? createdAt + int(1, 5) * HOUR : null;
    const pausedAccum = pausedAt ? Math.max(0, now - pausedAt - 30 * MIN) : 0;

    // escalation examples: an open ack-breached one (level 1) and a resolve-breached resolved one (level 2)
    let escalationLevel = 0;
    if (status === 'open' && ackBreachedAt !== null && i % 4 === 0) escalationLevel = 1;
    if ((status === 'resolved' || status === 'closed') && resolveState === 'breached' && i % 5 === 0) escalationLevel = 2;

    // dedupe key: the first two incidents share site+severity+title (duplicate pair)
    let dedupeKey: string | null = null;
    let duplicateOf: string | null = null;
    if (i === 1) {
      // duplicate of incident 0 — the open original holds the dedupe claim
      duplicateOf = w.incidents[0]!.id;
      dedupeKey = null;
    } else {
      dedupeKey = dedupeFingerprint({ orgId: w.orgId, siteId: site.id, severity, title });
    }
    if (status === 'closed') dedupeKey = null; // closing releases the claim

    db.run(
      `INSERT INTO incidents (id, org_id, number, title, description, severity, status, asset_id, site_id, region_id,
                              reporter_id, owner_id, escalated, escalation_level, sla_policy_id, dedupe_key, duplicate_of,
                              resolution_summary, acknowledged_at, resolved_at, closed_at, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, w.orgId, number, title,
      `Seed incident ${number}: observed by monitoring, triaged by ${reporter.name}.`,
      severity, status, asset?.id ?? null, site.id, site.regionId,
      reporter.id, owner?.id ?? null, escalationLevel > 0 ? 1 : 0, escalationLevel,
      policyIds.get(severity) ?? null, dedupeKey, duplicateOf,
      resolvedAt ? 'Root cause fixed and verified during observation window.' : null,
      ackedAt, resolvedAt, closedAt, 1, createdAt, closedAt ?? resolvedAt ?? ackedAt ?? createdAt);

    // keep app-side numbering consistent for future creates
    db.run(
      `INSERT INTO org_sequences (org_id, name, value) VALUES (?, 'incident', ?)
       ON CONFLICT(org_id, name) DO UPDATE SET value = MAX(org_sequences.value, excluded.value)`,
      w.orgId, seq);

    if (asset) {
      db.run('INSERT INTO incident_assets (org_id, incident_id, asset_id) VALUES (?, ?, ?)', w.orgId, id, asset.id);
    }

    // timeline events
    const ev = (type: string, at: number, actorId: string | null, payload: unknown) => {
      db.run('INSERT INTO incident_events (id, org_id, incident_id, type, actor_id, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        newId('iev'), w.orgId, id, type, actorId, JSON.stringify(payload), at);
    };
    ev('created', createdAt, reporter.id, { title, severity, asset_id: asset?.id ?? null, site_id: site.id });
    if (duplicateOf) ev('duplicate_linked', createdAt + MIN, reporter.id, { duplicate_of: duplicateOf });
    const hops: string[] = [];
    if (status !== 'open') hops.push('acknowledged');
    if (['investigating', 'mitigated', 'resolved', 'closed'].includes(status)) hops.push('investigating');
    if (['mitigated', 'resolved', 'closed'].includes(status)) hops.push('mitigated');
    if (['resolved', 'closed'].includes(status)) hops.push('resolved');
    if (status === 'closed') hops.push('closed');
    const hopTimes = [ackedAt, resolvedAt, closedAt];
    hops.forEach((h, hi) => {
      const at = ackedAt && h === 'acknowledged' ? ackedAt
        : resolvedAt && h === 'resolved' ? resolvedAt
        : closedAt && h === 'closed' ? closedAt
        : (ackedAt ?? createdAt) + (hi + 1) * 30 * MIN;
      ev('status_changed', at, i % 2 === 0 ? ops.id : admin.id, { from: hops[hi - 1] ?? 'open', to: h });
      void hopTimes;
    });
    if (i % 3 === 0) ev('comment', createdAt + 2 * HOUR, dispatcher.id, { body: 'On-site team dispatched, ETA one hour.' });
    if (escalationLevel > 0) {
      ev('escalated', createdAt + 3 * HOUR, null, { from_level: 0, to_level: escalationLevel, reason: 'SLA policy: deadline breached', automatic: true });
      db.run('INSERT INTO alerts (id, org_id, kind, message, resource_type, resource_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        newId('alr'), w.orgId, 'escalation', `Seed incident ${number} escalated to level ${escalationLevel}`, 'incident', id, createdAt + 3 * HOUR);
    }
    if (pausedAt) ev('status_changed', pausedAt, ops.id, { from: 'investigating', to: 'mitigated', sla_paused: true });

    // SLA row
    db.run(
      `INSERT INTO incident_sla (incident_id, org_id, policy_id, ack_due_at, resolve_due_at, ack_state, resolve_state,
                                 paused_at, paused_accum_ms, ack_at, resolved_at, ack_breached_at, resolve_breached_at,
                                 escalation_level, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, w.orgId, policyIds.get(severity) ?? null, ackDue, resolveDue, ackState, resolveState,
      pausedAt, pausedAccum, ackedAt, resolvedAt, ackBreachedAt, resolveBreachedAt, escalationLevel, now);

    // audit trail
    audit(db, { orgId: w.orgId, actorId: reporter.id, actorLabel: reporter.email, action: 'incident.created', resourceType: 'incident', resourceId: id, after: { number, title, severity, duplicate_of: duplicateOf }, at: createdAt });
    for (const h of hops) {
      audit(db, { orgId: w.orgId, actorId: ops.id, actorLabel: ops.email, action: h === 'resolved' ? 'incident.resolved' : 'incident.status_changed', resourceType: 'incident', resourceId: id, before: { status: hops[hops.indexOf(h) - 1] ?? 'open' }, after: { status: h }, at: createdAt + (hops.indexOf(h) + 1) * HOUR });
    }

    w.incidents.push({ id, number, orgId: w.orgId, severity, status, assetId: asset?.id ?? null, createdAt, ackedAt, resolvedAt, closedAt, policyId: policyIds.get(severity) ?? null, owner });
  }
}
const PRODUCT_NAMES = [
  'Fuel filter', 'Lube oil 20L', 'Coolant concentrate', 'Belt A-series', 'Fuse 60A',
  'Contactor 3-pole', 'Battery cell 2V', 'Rectifier module', 'Router SFP 10G', 'Fiber patch lead',
  'Compressor oil', 'Refrigerant R410a', 'Antenna feeder cable', 'Grounding kit', 'Air filter panel',
  'Vibration damper',
] as const;

interface InvWorld { warehouseIds: string[]; productIds: string[]; productBySku: Map<string, string> }

function seedInventory(db: Db, now: number, w: World): InvWorld {
  const invMgr = w.users.find((u) => u.role === 'inventory_manager')!;
  const warehouses: string[] = [];
  for (let k = 0; k < 2; k++) {
    const id = newId('wh');
    db.run('INSERT INTO warehouses (id, org_id, name, code, region_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id, w.orgId, k === 0 ? 'Main Warehouse' : 'Depot', `${w.users[0]!.email.split('@')[1]!.slice(0, 3).toUpperCase()}-W${k + 1}`,
      w.sites[k]!.regionId, now - 55 * DAY);
    warehouses.push(id);
  }

  const productIds: string[] = [];
  const productBySku = new Map<string, string>();
  const prefix = w.orgId.slice(-4).toUpperCase();
  for (let k = 0; k < PRODUCT_NAMES.length; k++) {
    const id = newId('prd');
    const sku = `P${String(k + 1).padStart(2, '0')}-${prefix}`;
    const reorderPoint = k % 4 === 0 ? 12 : k % 3 === 0 ? 6 : 3;
    db.run('INSERT INTO products (id, org_id, sku, name, category, unit, reorder_point, unit_cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, w.orgId, sku, PRODUCT_NAMES[k]!, k % 3 === 0 ? 'spares' : 'general', 'pcs', reorderPoint, int(800, 45_000), now - 54 * DAY);
    productIds.push(id);
    productBySku.set(sku, id);
  }

  // receipts: most products well-stocked, a few low (at/below reorder point)
  for (let k = 0; k < productIds.length; k++) {
    const qty = k % 5 === 3 ? int(1, 4) : k % 5 === 4 ? int(5, 11) : int(20, 80);
    const at = now - int(30, 50) * DAY;
    move(db, {
      orgId: w.orgId, warehouseId: warehouses[0]!, productId: productIds[k]!, kind: 'receipt',
      onHandDelta: qty, reason: 'Opening stock', actorId: invMgr.id, at, book: w.book,
      key: `seed-receipt-${w.orgId.slice(-6)}-${k}`,
    });
  }
  // one atomic inter-warehouse transfer per product family (bounded by available stock)
  for (let k = 0; k < 4; k++) {
    const transferId = newId('xfr');
    const avail = (w.book.get(bookKeyOf(warehouses[0]!, productIds[k]!))?.onHand ?? 0) - 2;
    if (avail < 1) continue;
    const qty = Math.min(int(2, 6), avail);
    const at = now - int(5, 20) * DAY;
    move(db, { orgId: w.orgId, warehouseId: warehouses[0]!, productId: productIds[k]!, kind: 'transfer_out', onHandDelta: -qty, transferId, reason: 'Depot restock', actorId: invMgr.id, at, book: w.book, key: `seed-xfr-out-${k}-${w.orgId.slice(-6)}` });
    move(db, { orgId: w.orgId, warehouseId: warehouses[1]!, productId: productIds[k]!, kind: 'transfer_in', onHandDelta: qty, transferId, reason: 'Depot restock', actorId: invMgr.id, at, book: w.book, key: `seed-xfr-in-${k}-${w.orgId.slice(-6)}` });
  }

  // low-stock alerts derived from the ledger-consistent book
  for (let k = 0; k < productIds.length; k++) {
    const reorderPoint = k % 4 === 0 ? 12 : k % 3 === 0 ? 6 : 3;
    const b = w.book.get(bookKeyOf(warehouses[0]!, productIds[k]!));
    if (b && b.onHand - b.reserved <= reorderPoint) {
      db.run(
        'INSERT INTO inventory_alerts (id, org_id, warehouse_id, product_id, kind, message, resolved, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)',
        newId('ial'), w.orgId, warehouses[0]!, productIds[k]!, 'low_stock',
        `${PRODUCT_NAMES[k]!} at ${b.onHand - b.reserved} available (reorder point ${reorderPoint})`, now - int(1, 3) * DAY);
    }
  }
  audit(db, { orgId: w.orgId, actorId: invMgr.id, actorLabel: invMgr.email, action: 'inventory.receipt', resourceType: 'org', resourceId: w.orgId, after: { note: 'opening stock receipts' }, at: now - 50 * DAY });
  return { warehouseIds: warehouses, productIds, productBySku };
}
const WO_STATUS_PLAN: string[] = [
  'draft', 'draft', 'draft',
  'assigned', 'assigned', 'assigned', 'assigned', 'assigned',
  'scheduled', 'scheduled', 'scheduled',
  'in_progress', 'in_progress', 'in_progress', 'in_progress',
  'completed', 'completed', 'completed', 'completed',
  'approved', 'approved', 'approved', 'approved',
  'rejected', 'rejected', 'cancelled',
];

const WO_TITLES = [
  'Replace fuel filter', 'Tighten battery terminals', 'Inspect cooling loop', 'Swap rectifier module',
  'Fiber re-termination', 'Generator load test', 'UPS capacitor replacement', 'Sensor calibration round',
  'Chiller belt tensioning', 'Antenna re-alignment', 'Pump seal replacement', 'Switch firmware upgrade',
  'HVAC filter change', 'Fuel polish service', 'Earth leakage investigation', 'Beacon lamp replacement',
  'Inverter string test', 'Tower climb inspection', 'Contactor replacement', 'Coolant top-up',
  'Grounding audit', 'Alarm panel test', 'Battery impedance test', 'Solar panel cleaning',
  'Cabinet rewire', 'Spare parts audit',
] as const;

function seedWorkOrders(db: Db, now: number, w: World, inv: InvWorld): void {
  const dispatcher = w.users.find((u) => u.role === 'dispatcher')!;
  const admin = w.users[0]!;
  const ops = w.users.find((u) => u.role === 'ops_manager')!;
  const engineers = w.engineers;
  let seq = 0;
  let woVersion = 0;

  for (let i = 0; i < WO_STATUS_PLAN.length; i++) {
    const status = WO_STATUS_PLAN[i]!;
    seq++;
    const priority = PRIORITIES[i % PRIORITIES.length]!;
    const createdAt = now - (15 - Math.floor(i / 2)) * DAY - int(0, 10) * HOUR;
    const linkedIncident = i < 18 ? w.incidents[i % w.incidents.length]! : null;
    const asset = linkedIncident?.assetId
      ? w.assets.find((a) => a.id === linkedIncident.assetId)!
      : i % 3 === 0 ? w.assets[(i * 5) % w.assets.length]! : null;
    const siteId = asset?.siteId ?? (linkedIncident ? w.sites.find((s) => s.id === asset?.siteId)?.id ?? null : null);
    const regionId = siteId ? w.sites.find((s) => s.id === siteId)?.regionId ?? null : null;
    const assignee = ['draft'].includes(status) ? null : engineers[i % engineers.length]!;
    const id = newId('wo');
    const number = `WO-${String(seq).padStart(4, '0')}`;
    const title = WO_TITLES[i % WO_TITLES.length]!;

    const startedAt = ['in_progress', 'completed', 'approved', 'rejected', 'cancelled'].includes(status) ? createdAt + int(2, 30) * HOUR : null;
    const completedAt = ['completed', 'approved', 'rejected'].includes(status) ? (startedAt ?? createdAt) + int(1, 20) * HOUR : null;
    const decidedAt = ['approved', 'rejected', 'cancelled'].includes(status) ? (completedAt ?? createdAt) + int(1, 10) * HOUR : null;
    const dueAt = createdAt + int(1, 10) * DAY;
    const scheduledStart = ['scheduled', 'in_progress', 'completed', 'approved', 'rejected'].includes(status) ? createdAt + int(4, 48) * HOUR : null;

    // status path + version
    const path: string[] = ['draft'];
    if (status !== 'draft') path.push('assigned');
    if (['scheduled', 'in_progress', 'completed', 'approved', 'rejected'].includes(status)) path.push('scheduled');
    if (['in_progress', 'completed', 'approved', 'rejected'].includes(status)) path.push('in_progress');
    if (['completed', 'approved', 'rejected'].includes(status)) path.push('completed');
    if (status === 'approved') path.push('approved');
    if (status === 'rejected') path.push('rejected');
    if (status === 'cancelled') { path.length = 1; path.push('draft', 'cancelled'); }

    db.run(
      `INSERT INTO work_orders (id, org_id, number, incident_id, asset_id, site_id, region_id, title, description, status, priority,
                                assignee_id, requested_by_id, approved_by_id, scheduled_start, scheduled_end, due_at,
                                started_at, completed_at, decided_at, completion_notes, rejection_reason, cancellation_reason,
                                version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, w.orgId, number, linkedIncident?.id ?? null, asset?.id ?? null, siteId, regionId, title,
      `Seed work order ${number}.`, status, priority,
      assignee?.id ?? null, dispatcher.id,
      status === 'approved' || status === 'rejected' ? ops.id : null,
      scheduledStart, scheduledStart ? scheduledStart + 4 * HOUR : null, dueAt,
      startedAt, completedAt, decidedAt,
      completedAt ? 'All checklist items completed and verified.' : null,
      status === 'rejected' ? 'Findings did not match the site report.' : null,
      status === 'cancelled' ? 'Superseded by a broader maintenance campaign.' : null,
      path.length - 1, createdAt, decidedAt ?? completedAt ?? createdAt);
    db.run(
      `INSERT INTO org_sequences (org_id, name, value) VALUES (?, 'work_order', ?)
       ON CONFLICT(org_id, name) DO UPDATE SET value = MAX(org_sequences.value, excluded.value)`,
      w.orgId, seq);

    // checklist
    const checklistLabels = ['Isolate and lock out', 'Inspect component', 'Replace/repair as needed', 'Functional test', 'Clean and restore area'];
    const nItems = 2 + (i % 3);
    const doneAll = ['completed', 'approved', 'rejected'].includes(status);
    for (let c = 0; c < nItems; c++) {
      const done = doneAll || (status === 'in_progress' && c === 0);
      db.run('INSERT INTO work_order_checklist (id, org_id, work_order_id, position, label, done, done_by_id, done_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        newId('wcl'), w.orgId, id, c, checklistLabels[c]!, done ? 1 : 0,
        done ? assignee?.id ?? admin.id : null, done ? (startedAt ?? createdAt) + (c + 1) * HOUR : null, createdAt);
    }

    // status history
    for (let h = 1; h < path.length; h++) {
      db.run('INSERT INTO work_order_status_history (id, org_id, work_order_id, from_status, to_status, actor_id, note, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        newId('wsh'), w.orgId, id, path[h - 1]!, path[h]!, h % 2 === 0 ? admin.id : dispatcher.id, null,
        createdAt + h * int(1, 6) * HOUR);
    }

    // required skills + evidence
    if (i % 3 === 0) {
      const skillRow = db.get('SELECT id FROM skills WHERE org_id = ? AND name = ?', w.orgId, i % 2 === 0 ? 'diesel' : 'networking');
      if (skillRow) db.run('INSERT INTO work_order_required_skills (org_id, work_order_id, skill_id) VALUES (?, ?, ?)', w.orgId, id, String(skillRow.id));
    }
    if (completedAt) {
      db.run('INSERT INTO work_order_evidence (id, org_id, work_order_id, kind, label, data, created_by_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        newId('eve'), w.orgId, id, 'note', 'Completion notes', 'Photo evidence attached on-site; readings within spec.', assignee?.id ?? admin.id, completedAt);
    }

    // audit
    audit(db, { orgId: w.orgId, actorId: dispatcher.id, actorLabel: dispatcher.email, action: 'workorder.created', resourceType: 'work_order', resourceId: id, after: { number, title, priority }, at: createdAt });
    if (assignee) audit(db, { orgId: w.orgId, actorId: dispatcher.id, actorLabel: dispatcher.email, action: 'workorder.assigned', resourceType: 'work_order', resourceId: id, before: { assignee_id: null }, after: { assignee_id: assignee.id }, at: createdAt + HOUR });

    w.wos.push({ id, number, orgId: w.orgId, status, priority, assignee, assetId: asset?.id ?? null, incidentId: linkedIncident?.id ?? null, siteId, createdAt });
    void woVersion;
  }

  // ---- reservations tied to work orders (ledger-consistent via move()) ----
  const reservePlan: { woIndex: number; consume: boolean }[] = [
    { woIndex: 11, consume: false }, { woIndex: 12, consume: false }, { woIndex: 13, consume: false }, { woIndex: 14, consume: false },
    { woIndex: 15, consume: true }, { woIndex: 16, consume: true }, { woIndex: 17, consume: true }, { woIndex: 19, consume: true },
  ];
  for (const rp of reservePlan) {
    const wo = w.wos[rp.woIndex]!;
    const productIdx = rp.woIndex % inv.productIds.length;
    const avail = (w.book.get(bookKeyOf(inv.warehouseIds[0]!, inv.productIds[productIdx]!))?.onHand ?? 0)
      - (w.book.get(bookKeyOf(inv.warehouseIds[0]!, inv.productIds[productIdx]!))?.reserved ?? 0);
    if (avail < 1) continue;
    const qty = Math.min(int(1, 3), avail);
    const at = wo.createdAt + 2 * HOUR;
    const resId = newId('res');
    db.run(
      `INSERT INTO inventory_reservations (id, org_id, work_order_id, warehouse_id, product_id, qty, status, created_at, updated_at, decided_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      resId, w.orgId, wo.id, inv.warehouseIds[0]!, inv.productIds[productIdx]!, qty,
      rp.consume ? 'consumed' : 'active', at, rp.consume ? at + HOUR : at, rp.consume ? at + HOUR : null);
    move(db, {
      orgId: w.orgId, warehouseId: inv.warehouseIds[0]!, productId: inv.productIds[productIdx]!, kind: 'reserve',
      reservedDelta: qty, reservationId: resId, workOrderId: wo.id, reason: `Reserved for ${wo.number}`,
      actorId: w.users.find((u) => u.role === 'inventory_manager')!.id, at, book: w.book,
      key: `seed-res-${wo.number}`,
    });
    if (rp.consume) {
      move(db, {
        orgId: w.orgId, warehouseId: inv.warehouseIds[0]!, productId: inv.productIds[productIdx]!, kind: 'reserve_consume',
        onHandDelta: -qty, reservedDelta: -qty, reservationId: resId, workOrderId: wo.id, reason: `Consumed by ${wo.number}`,
        actorId: wo.assignee?.id ?? null, at: at + HOUR, book: w.book,
      });
    }
  }
}
// ---- main ----
async function main(): Promise<void> {
  const reset = process.argv.includes('--reset');
  if (reset) {
    for (const suffix of ['', '-wal', '-shm']) {
      if (existsSync(dbPath + suffix)) rmSync(dbPath + suffix);
    }
    console.log(`Removed database at ${dbPath}`);
  } else if (existsSync(dbPath)) {
    const probe = openDb(dbPath);
    const orgs = Number(probe.get('SELECT COUNT(*) AS c FROM organizations')?.c ?? 0);
    probe.close();
    if (orgs > 0) {
      console.error('Database already contains seeded organizations. Re-run with --reset to wipe and reseed.');
      process.exit(1);
    }
  }

  const db = openDb(dbPath);
  db.migrate();
  const now = Date.now();
  const passwordHash = await hashPassword('DemoPass123');

  const worlds: World[] = [];
  for (const spec of [
    { name: 'Acme Facilities', slug: 'acme', prefix: 'ACM', adminEmail: 'boss@acme.test', policyTighten: false },
    { name: 'Globex Energy', slug: 'globex', prefix: 'GLX', adminEmail: 'boss@globex.test', policyTighten: true },
  ]) {
    const w = seedOrg(db, now, { ...spec, passwordHash });
    seedIncidents(db, now, w, w.policyIds);
    const inv = seedInventory(db, now, w);
    seedWorkOrders(db, now, w, inv);
    worlds.push(w);
  }

  // a little durable-job history so the admin jobs panel is not empty
  for (const w of worlds) {
    for (let k = 0; k < 6; k++) {
      db.run(
        `INSERT INTO jobs (id, org_id, type, payload, run_at, attempts, max_attempts, status, dedupe_key, locked_by, locked_at, last_run_at, created_at, updated_at)
         VALUES (?, ?, ?, '{}', ?, 1, 5, 'succeeded', ?, NULL, NULL, ?, ?, ?)`,
        newId('job'), w.orgId, k % 2 === 0 ? 'sla_scan' : 'low_stock_scan',
        now - (6 - k) * 10 * MIN, `seed-job-${w.orgId.slice(-6)}-${k}`, now - (6 - k) * 10 * MIN, now - (6 - k) * 10 * MIN, now - (6 - k) * 10 * MIN);
    }
  }

  const count = (table: string, orgId?: string): number => {
    const row = orgId
      ? db.get(`SELECT COUNT(*) AS c FROM ${table} WHERE org_id = ?`, orgId)
      : db.get(`SELECT COUNT(*) AS c FROM ${table}`);
    return Number(row?.c ?? 0);
  };
  console.log('Seed complete.');
  for (const w of worlds) {
    console.log(`  ${w.orgId.slice(0, 12)}… users=${count('users')} assets=${count('assets', w.orgId)} incidents=${count('incidents', w.orgId)} work_orders=${count('work_orders', w.orgId)} products=${count('products', w.orgId)} movements=${db.get('SELECT COUNT(*) AS c FROM inventory_movements WHERE org_id = ?', w.orgId)?.c ?? 0} audit=${count('audit_events', w.orgId)}`);
  }
  console.log(`  totals: assets=${count('assets')} incidents=${count('incidents')} work_orders=${count('work_orders')} users=${count('users')} products=${count('products')} audit_events=${count('audit_events')}`);
  console.log('');
  console.log('Demo credentials (LOCAL ONLY — every demo user shares this password):');
  console.log('  password: DemoPass123');
  for (const w of worlds) {
    for (const u of w.users) console.log(`  ${u.role.padEnd(18)} ${u.email}`);
  }
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
