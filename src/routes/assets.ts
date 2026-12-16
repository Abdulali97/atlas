import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../http.ts';
import { requirePerm, requireWrite } from '../http.ts';
import { parse, uuidish, pagination } from '../validate.ts';
import { notFound, conflict, badRequest } from '../errors.ts';
import { newId } from '../ids.ts';
import { publishChange, audit, computeHealth, clampInt } from './helpers.ts';
import { recordAudit } from '../audit.ts';

const ASSET_CATEGORIES = ['generator','ups','battery_bank','solar_inverter','hvac','chiller','router','switch','fiber_termination','tower','antenna','sensor','pump','rectifier','fuel_tank','other'] as const;
const ASSET_STATUSES = ['operational','degraded','maintenance','down','decommissioned'] as const;
const CRITICALITIES = ['low','medium','high','critical'] as const;

const createAssetSchema = z.object({
  name: z.string().min(1).max(200),
  category: z.enum(ASSET_CATEGORIES),
  siteId: uuidish,
  buildingId: uuidish.nullish(),
  serial: z.string().min(1).max(100).nullish(),
  status: z.enum(ASSET_STATUSES).default('operational'),
  criticality: z.enum(CRITICALITIES).default('medium'),
  ownerUserId: uuidish.nullish(),
  firmware: z.string().max(100).nullish(),
  notes: z.string().max(2000).nullish(),
}).strict();

const updateAssetSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  category: z.enum(ASSET_CATEGORIES).optional(),
  siteId: uuidish.optional(),
  buildingId: uuidish.nullish().optional(),
  serial: z.string().min(1).max(100).nullish().optional(),
  status: z.enum(ASSET_STATUSES).optional(),
  criticality: z.enum(CRITICALITIES).optional(),
  ownerUserId: uuidish.nullish().optional(),
  firmware: z.string().max(100).nullish().optional(),
  notes: z.string().max(2000).nullish().optional(),
  expectedVersion: z.number().int().min(0),
}).strict();

const listAssetsSchema = z.object({
  search: z.string().max(200).optional(),
  category: z.enum(ASSET_CATEGORIES).optional(),
  status: z.enum(ASSET_STATUSES).optional(),
  criticality: z.enum(CRITICALITIES).optional(),
  siteId: uuidish.optional(),
  buildingId: uuidish.optional(),
  regionId: uuidish.optional(),
  ownerId: uuidish.optional(),
  ...pagination,
});

const dependencySchema = z.object({
  dependsOnAssetId: uuidish,
  dependencyType: z.enum(['powers','cools','connects_to','monitors','mounts','feeds']).default('powers'),
}).strict();

const maintenanceSchema = z.object({
  kind: z.enum(['preventive','corrective','inspection','upgrade']),
  notes: z.string().max(4000).optional(),
  costCents: z.number().int().min(0).max(1_000_000_00).optional(),
  performedAt: z.number().int().positive().optional(),
}).strict();

const regionSchema = z.object({ name: z.string().min(1).max(120), code: z.string().min(1).max(30) }).strict();
const siteSchema = z.object({ name: z.string().min(1).max(120), code: z.string().min(1).max(30), regionId: uuidish, address: z.string().max(300).nullish() }).strict();
const buildingSchema = z.object({ name: z.string().min(1).max(120), code: z.string().min(1).max(30), siteId: uuidish }).strict();

type AssetRow = Record<string, unknown>;

function assetDto(db: Deps['db'], row: AssetRow): AssetRow {
  const open = db.all(
    `SELECT severity FROM incidents
      WHERE org_id = ? AND asset_id = ? AND status IN ('open','acknowledged','investigating','mitigated')`,
    row.org_id, row.id,
  ) as { severity: string }[];
  return {
    ...row,
    health: computeHealth(String(row.status), open),
    open_incidents: open.length,
  };
}

/** DFS over "depends on" edges to detect cycles when adding A→B. */
function findCyclePath(db: Deps['db'], orgId: string, fromId: string, targetId: string): string[] | null {
  // Does `fromId` reach `targetId` following depends_on edges?
  const seen = new Set<string>();
  const stack: { node: string; path: string[] }[] = [{ node: fromId, path: [fromId] }];
  while (stack.length) {
    const { node, path } = stack.pop()!;
    if (node === targetId) return [...path, targetId];
    if (seen.has(node)) continue;
    seen.add(node);
    const edges = db.all(
      'SELECT depends_on_asset_id FROM asset_dependencies WHERE org_id = ? AND asset_id = ?',
      orgId, node,
    );
    for (const e of edges) {
      stack.push({ node: String(e.depends_on_asset_id), path: [...path, String(e.depends_on_asset_id)] });
    }
  }
  return null;
}

export function assetRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, clock } = deps;

  // ---------- hierarchy: regions / sites / buildings ----------

  app.get('/api/regions', async (req) => {
    const ctx = requirePerm(req, deps, 'assets:read');
    return db.all('SELECT * FROM regions WHERE org_id = ? ORDER BY name', ctx.orgId);
  });

  app.post('/api/regions', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'assets:write');
    const body = parse(regionSchema, req.body);
    if (db.get('SELECT 1 AS x FROM regions WHERE org_id = ? AND code = ?', ctx.orgId, body.code)) {
      throw conflict('Region code already exists in this organization', 'code_taken');
    }
    const id = newId('reg');
    db.run('INSERT INTO regions (id, org_id, name, code, created_at) VALUES (?, ?, ?, ?, ?)',
      id, ctx.orgId, body.name, body.code, clock.now());
    audit(deps, ctx, { action: 'region.created', resourceType: 'region', resourceId: id, after: body });
    publishChange(deps, ctx, 'hierarchy.updated', { kind: 'region', id });
    return reply.code(201).send(db.get('SELECT * FROM regions WHERE id = ?', id));
  });

  app.get('/api/sites', async (req) => {
    const ctx = requirePerm(req, deps, 'assets:read');
    const q = parse(z.object({ regionId: uuidish.optional() }), req.query);
    const where = ['s.org_id = ?'];
    const params: unknown[] = [ctx.orgId];
    if (q.regionId) { where.push('s.region_id = ?'); params.push(q.regionId); }
    return db.all(
      `SELECT s.*, r.name AS region_name FROM sites s JOIN regions r ON r.id = s.region_id
        WHERE ${where.join(' AND ')} ORDER BY s.name`, ...params);
  });

  app.post('/api/sites', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'assets:write');
    const body = parse(siteSchema, req.body);
    const region = db.get('SELECT 1 AS x FROM regions WHERE id = ? AND org_id = ?', body.regionId, ctx.orgId);
    if (!region) throw notFound('Region not found in your organization');
    if (db.get('SELECT 1 AS x FROM sites WHERE org_id = ? AND code = ?', ctx.orgId, body.code)) {
      throw conflict('Site code already exists in this organization', 'code_taken');
    }
    const id = newId('site');
    db.run('INSERT INTO sites (id, org_id, region_id, name, code, address, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, ctx.orgId, body.regionId, body.name, body.code, body.address ?? null, clock.now());
    audit(deps, ctx, { action: 'site.created', resourceType: 'site', resourceId: id, after: body });
    publishChange(deps, ctx, 'hierarchy.updated', { kind: 'site', id });
    return reply.code(201).send(db.get('SELECT * FROM sites WHERE id = ?', id));
  });

  app.get('/api/buildings', async (req) => {
    const ctx = requirePerm(req, deps, 'assets:read');
    const q = parse(z.object({ siteId: uuidish.optional() }), req.query);
    const where = ['b.org_id = ?'];
    const params: unknown[] = [ctx.orgId];
    if (q.siteId) { where.push('b.site_id = ?'); params.push(q.siteId); }
    return db.all(
      `SELECT b.*, s.name AS site_name FROM buildings b JOIN sites s ON s.id = b.site_id
        WHERE ${where.join(' AND ')} ORDER BY b.name`, ...params);
  });

  app.post('/api/buildings', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'assets:write');
    const body = parse(buildingSchema, req.body);
    const site = db.get('SELECT 1 AS x FROM sites WHERE id = ? AND org_id = ?', body.siteId, ctx.orgId);
    if (!site) throw notFound('Site not found in your organization');
    if (db.get('SELECT 1 AS x FROM buildings WHERE site_id = ? AND code = ?', body.siteId, body.code)) {
      throw conflict('Building code already exists at this site', 'code_taken');
    }
    const id = newId('bld');
    db.run('INSERT INTO buildings (id, org_id, site_id, name, code, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id, ctx.orgId, body.siteId, body.name, body.code, clock.now());
    audit(deps, ctx, { action: 'building.created', resourceType: 'building', resourceId: id, after: body });
    publishChange(deps, ctx, 'hierarchy.updated', { kind: 'building', id });
    return reply.code(201).send(db.get('SELECT * FROM buildings WHERE id = ?', id));
  });

  // ---------- assets ----------

  app.get('/api/assets', async (req) => {
    const ctx = requirePerm(req, deps, 'assets:read');
    const q = parse(listAssetsSchema, req.query);
    const where = ['a.org_id = ?'];
    const params: unknown[] = [ctx.orgId];
    if (q.search) {
      where.push('(a.name LIKE ? OR a.serial LIKE ? OR a.notes LIKE ?)');
      const like = `%${q.search.replace(/[%_]/g, (m) => `\\${m}`)}%`;
      params.push(like, like, like);
    }
    if (q.category) { where.push('a.category = ?'); params.push(q.category); }
    if (q.status) { where.push('a.status = ?'); params.push(q.status); }
    if (q.criticality) { where.push('a.criticality = ?'); params.push(q.criticality); }
    if (q.siteId) { where.push('a.site_id = ?'); params.push(q.siteId); }
    if (q.buildingId) { where.push('a.building_id = ?'); params.push(q.buildingId); }
    if (q.ownerId) { where.push('a.owner_user_id = ?'); params.push(q.ownerId); }
    if (q.regionId) { where.push('a.site_id IN (SELECT id FROM sites WHERE region_id = ?)'); params.push(q.regionId); }
    const clause = where.join(' AND ');
    const total = Number(db.get(`SELECT COUNT(*) AS c FROM assets a WHERE ${clause}`, ...params)?.c ?? 0);
    const rows = db.all(
      `SELECT a.*, s.name AS site_name, s.code AS site_code, r.name AS region_name,
              u.name AS owner_name
         FROM assets a
         JOIN sites s ON s.id = a.site_id
         JOIN regions r ON r.id = s.region_id
         LEFT JOIN users u ON u.id = a.owner_user_id
        WHERE ${clause}
        ORDER BY CASE a.criticality WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
                 a.name
        LIMIT ? OFFSET ?`,
      ...params, q.limit, q.offset);
    return { rows: rows.map((r) => assetDto(db, r)), total, limit: q.limit, offset: q.offset };
  });

  app.post('/api/assets', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'assets:write');
    const body = parse(createAssetSchema, req.body);
    const site = db.get('SELECT 1 AS x FROM sites WHERE id = ? AND org_id = ?', body.siteId, ctx.orgId);
    if (!site) throw notFound('Site not found in your organization');
    if (body.buildingId) {
      const b = db.get('SELECT 1 AS x FROM buildings WHERE id = ? AND org_id = ? AND site_id = ?', body.buildingId, ctx.orgId, body.siteId);
      if (!b) throw badRequest('Building does not belong to the selected site');
    }
    if (body.serial && db.get('SELECT 1 AS x FROM assets WHERE org_id = ? AND serial = ?', ctx.orgId, body.serial)) {
      throw conflict('An asset with this serial already exists', 'serial_taken');
    }
    if (body.ownerUserId) {
      const m = db.get('SELECT 1 AS x FROM memberships WHERE user_id = ? AND org_id = ?', body.ownerUserId, ctx.orgId);
      if (!m) throw badRequest('Owner must be a member of your organization');
    }
    const id = newId('ast');
    const now = clock.now();
    db.run(
      `INSERT INTO assets (id, org_id, site_id, building_id, name, category, serial, status, criticality,
                           owner_user_id, firmware, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, ctx.orgId, body.siteId, body.buildingId ?? null, body.name, body.category,
      body.serial ?? null, body.status, body.criticality, body.ownerUserId ?? null,
      body.firmware ?? null, body.notes ?? null, now, now);
    audit(deps, ctx, { action: 'asset.created', resourceType: 'asset', resourceId: id, after: body });
    publishChange(deps, ctx, 'asset.updated', { id, status: body.status });
    return reply.code(201).send(assetDto(db, db.get('SELECT * FROM assets WHERE id = ?', id)!));
  });

  app.get('/api/assets/:id', async (req) => {
    const ctx = requirePerm(req, deps, 'assets:read');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const row = db.get(
      `SELECT a.*, s.name AS site_name, s.code AS site_code, r.name AS region_name, r.id AS region_id,
              b.name AS building_name, u.name AS owner_name
         FROM assets a
         JOIN sites s ON s.id = a.site_id
         JOIN regions r ON r.id = s.region_id
         LEFT JOIN buildings b ON b.id = a.building_id
         LEFT JOIN users u ON u.id = a.owner_user_id
        WHERE a.id = ? AND a.org_id = ?`, id, ctx.orgId);
    if (!row) throw notFound('Asset not found');
    const dependencies = db.all(
      `SELECT d.*, dep.name AS depends_on_name, dep.category AS depends_on_category
         FROM asset_dependencies d JOIN assets dep ON dep.id = d.depends_on_asset_id
        WHERE d.org_id = ? AND d.asset_id = ?`, ctx.orgId, id);
    const dependents = db.all(
      `SELECT d.*, src.name AS dependent_name, src.category AS dependent_category
         FROM asset_dependencies d JOIN assets src ON src.id = d.asset_id
        WHERE d.org_id = ? AND d.depends_on_asset_id = ?`, ctx.orgId, id);
    const maintenance = db.all(
      `SELECT m.*, u.name AS performed_by_name FROM maintenance_records m
         LEFT JOIN users u ON u.id = m.user_id
        WHERE m.org_id = ? AND m.asset_id = ? ORDER BY m.performed_at DESC LIMIT 50`, ctx.orgId, id);
    const incidents = db.all(
      `SELECT id, number, title, severity, status, created_at FROM incidents
        WHERE org_id = ? AND asset_id = ? ORDER BY created_at DESC LIMIT 20`, ctx.orgId, id);
    return { ...assetDto(db, row), dependencies, dependents, maintenance, incidents };
  });

  app.patch('/api/assets/:id', async (req) => {
    const ctx = requireWrite(req, deps, 'assets:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(updateAssetSchema, req.body);
    const before = db.get('SELECT * FROM assets WHERE id = ? AND org_id = ?', id, ctx.orgId);
    if (!before) throw notFound('Asset not found');
    if (Number(before.version) !== body.expectedVersion) {
      throw conflict('Asset was modified by someone else (version mismatch)', 'version_conflict', {
        currentVersion: before.version,
      });
    }
    if (body.siteId) {
      const site = db.get('SELECT 1 AS x FROM sites WHERE id = ? AND org_id = ?', body.siteId, ctx.orgId);
      if (!site) throw notFound('Site not found in your organization');
    }
    if (body.serial && db.get('SELECT 1 AS x FROM assets WHERE org_id = ? AND serial = ? AND id <> ?', ctx.orgId, body.serial, id)) {
      throw conflict('An asset with this serial already exists', 'serial_taken');
    }
    const colOf: Record<string, string> = {
      name: 'name', category: 'category', siteId: 'site_id', buildingId: 'building_id',
      serial: 'serial', status: 'status', criticality: 'criticality',
      ownerUserId: 'owner_user_id', firmware: 'firmware', notes: 'notes',
    };
    const fields: string[] = [];
    const params: unknown[] = [];
    for (const [camel, col] of Object.entries(colOf)) {
      if (camel in body) {
        fields.push(`${col} = ?`);
        params.push((body as Record<string, unknown>)[camel] ?? null);
      }
    }
    // optimistic concurrency: version bump guarded by expected version
    const now = clock.now();
    const res = db.run(
      `UPDATE assets SET ${fields.join(', ') || 'updated_at = updated_at'}, version = version + 1, updated_at = ?
        WHERE id = ? AND org_id = ? AND version = ?`,
      ...params, now, id, ctx.orgId, body.expectedVersion);
    if (Number(res.changes) !== 1) {
      throw conflict('Asset was modified by someone else (version mismatch)', 'version_conflict');
    }
    if (body.status && body.status !== before.status) {
      audit(deps, ctx, {
        action: 'asset.status_changed', resourceType: 'asset', resourceId: id,
        before: { status: before.status }, after: { status: body.status },
      });
    } else {
      audit(deps, ctx, {
        action: 'asset.updated', resourceType: 'asset', resourceId: id,
        before: { name: before.name, status: before.status, criticality: before.criticality },
        after: body,
      });
    }
    publishChange(deps, ctx, 'asset.updated', { id });
    return assetDto(db, db.get('SELECT * FROM assets WHERE id = ?', id)!);
  });

  app.delete('/api/assets/:id', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'assets:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const row = db.get('SELECT * FROM assets WHERE id = ? AND org_id = ?', id, ctx.orgId);
    if (!row) throw notFound('Asset not found');
    const openIncidents = Number(db.get(
      `SELECT COUNT(*) AS c FROM incidents WHERE org_id = ? AND asset_id = ? AND status <> 'closed'`, ctx.orgId, id)?.c ?? 0);
    if (openIncidents > 0) throw conflict('Cannot delete an asset with open incidents; decommission it instead', 'asset_in_use');
    const dependents = Number(db.get(
      'SELECT COUNT(*) AS c FROM asset_dependencies WHERE org_id = ? AND depends_on_asset_id = ?', ctx.orgId, id)?.c ?? 0);
    if (dependents > 0) throw conflict('Other assets depend on this asset; remove dependencies first', 'asset_in_use');
    db.tx(() => {
      db.run('DELETE FROM asset_dependencies WHERE org_id = ? AND asset_id = ?', ctx.orgId, id);
      db.run('DELETE FROM maintenance_records WHERE org_id = ? AND asset_id = ?', ctx.orgId, id);
      db.run('DELETE FROM assets WHERE id = ? AND org_id = ?', id, ctx.orgId);
      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: 'asset.deleted', resourceType: 'asset', resourceId: id,
        before: { name: row.name, status: row.status },
        requestId: ctx.requestId, ip: ctx.ip, createdAt: clock.now(),
      });
    });
    publishChange(deps, ctx, 'asset.deleted', { id });
    return reply.code(204).send();
  });

  // ---------- dependencies ----------

  app.post('/api/assets/:id/dependencies', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'assets:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(dependencySchema, req.body);
    const asset = db.get('SELECT 1 AS x FROM assets WHERE id = ? AND org_id = ?', id, ctx.orgId);
    if (!asset) throw notFound('Asset not found');
    const target = db.get('SELECT 1 AS x FROM assets WHERE id = ? AND org_id = ?', body.dependsOnAssetId, ctx.orgId);
    if (!target) throw notFound('Dependency target not found in your organization');
    if (id === body.dependsOnAssetId) throw badRequest('An asset cannot depend on itself');
    // Cycle detection: if the target already (transitively) depends on this
    // asset, adding this edge would create a cycle.
    const cycle = findCyclePath(db, ctx.orgId, body.dependsOnAssetId, id);
    if (cycle) {
      throw conflict(`Adding this dependency would create a cycle: ${cycle.join(' → ')}`, 'dependency_cycle', { cycle });
    }
    db.run(
      `INSERT INTO asset_dependencies (org_id, asset_id, depends_on_asset_id, dependency_type, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(asset_id, depends_on_asset_id, dependency_type) DO NOTHING`,
      ctx.orgId, id, body.dependsOnAssetId, body.dependencyType, clock.now());
    audit(deps, ctx, {
      action: 'asset.dependency_added', resourceType: 'asset', resourceId: id,
      after: { depends_on: body.dependsOnAssetId, type: body.dependencyType },
    });
    publishChange(deps, ctx, 'asset.updated', { id });
    return reply.code(201).send({ ok: true });
  });

  app.delete('/api/assets/:id/dependencies', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'assets:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(z.object({
      dependsOnAssetId: uuidish,
      dependencyType: z.enum(['powers','cools','connects_to','monitors','mounts','feeds']).optional(),
    }).strict(), req.body ?? {});
    const res = body.dependencyType
      ? db.run('DELETE FROM asset_dependencies WHERE org_id = ? AND asset_id = ? AND depends_on_asset_id = ? AND dependency_type = ?',
          ctx.orgId, id, body.dependsOnAssetId, body.dependencyType)
      : db.run('DELETE FROM asset_dependencies WHERE org_id = ? AND asset_id = ? AND depends_on_asset_id = ?',
          ctx.orgId, id, body.dependsOnAssetId);
    if (Number(res.changes) === 0) throw notFound('Dependency not found');
    audit(deps, ctx, {
      action: 'asset.dependency_removed', resourceType: 'asset', resourceId: id,
      before: { depends_on: body.dependsOnAssetId },
    });
    publishChange(deps, ctx, 'asset.updated', { id });
    return reply.code(204).send();
  });

  app.get('/api/assets/:id/graph', async (req) => {
    const ctx = requirePerm(req, deps, 'assets:read');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const depth = clampInt(req.query && (req.query as Record<string, unknown>).depth, 1, 5, 2);
    const nodes = new Map<string, AssetRow>();
    const edges: { from: string; to: string; type: string }[] = [];
    const collect = (assetId: string, level: number) => {
      if (level > depth || nodes.has(assetId)) return;
      const row = db.get(
        `SELECT a.*, s.name AS site_name FROM assets a JOIN sites s ON s.id = a.site_id
          WHERE a.id = ? AND a.org_id = ?`, assetId, ctx.orgId);
      if (!row) return;
      nodes.set(assetId, row);
      const ups = db.all('SELECT depends_on_asset_id, dependency_type FROM asset_dependencies WHERE org_id = ? AND asset_id = ?', ctx.orgId, assetId);
      const downs = db.all('SELECT asset_id, dependency_type FROM asset_dependencies WHERE org_id = ? AND depends_on_asset_id = ?', ctx.orgId, assetId);
      for (const u of ups) {
        edges.push({ from: assetId, to: String(u.depends_on_asset_id), type: String(u.dependency_type) });
        collect(String(u.depends_on_asset_id), level + 1);
      }
      for (const d of downs) {
        edges.push({ from: String(d.asset_id), to: assetId, type: String(d.dependency_type) });
        collect(String(d.asset_id), level + 1);
      }
    };
    collect(id, 1);
    return { nodes: [...nodes.values()].map((n) => assetDto(db, n)), edges };
  });

  // ---------- maintenance ----------

  app.post('/api/assets/:id/maintenance', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'assets:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(maintenanceSchema, req.body);
    const asset = db.get('SELECT 1 AS x FROM assets WHERE id = ? AND org_id = ?', id, ctx.orgId);
    if (!asset) throw notFound('Asset not found');
    const mid = newId('mnt');
    const performedAt = body.performedAt ?? clock.now();
    db.tx(() => {
      db.run(
        `INSERT INTO maintenance_records (id, org_id, asset_id, user_id, kind, performed_at, notes, cost_cents, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        mid, ctx.orgId, id, ctx.userId, body.kind, performedAt, body.notes ?? null, body.costCents ?? null, clock.now());
      db.run('UPDATE assets SET last_maintenance_at = ?, updated_at = ? WHERE id = ? AND org_id = ?',
        performedAt, clock.now(), id, ctx.orgId);
      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: 'asset.maintenance_recorded', resourceType: 'asset', resourceId: id,
        after: { kind: body.kind, performed_at: performedAt, cost_cents: body.costCents ?? null },
        requestId: ctx.requestId, ip: ctx.ip, createdAt: clock.now(),
      });
    });
    publishChange(deps, ctx, 'asset.updated', { id });
    return reply.code(201).send(db.get('SELECT * FROM maintenance_records WHERE id = ?', mid));
  });
}