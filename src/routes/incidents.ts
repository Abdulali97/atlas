import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../http.ts';
import { requirePerm, requireWrite } from '../http.ts';
import { parse, uuidish, pagination } from '../validate.ts';
import { notFound, conflict, badRequest } from '../errors.ts';
import { newId } from '../ids.ts';
import { publishChange } from './helpers.ts';
import { getIncidentOrFail, incidentDto, addIncidentEvent, incidentTimeline } from '../services/incidents-common.ts';
import { ensureSlaRow } from '../services/sla.ts';
import { dedupeFingerprint } from '../services/dedupe.ts';
import { assetStatusForIncident, type Severity } from '../state/incident.ts';
import { recordAudit } from '../audit.ts';

const createIncidentSchema = z.object({
  title: z.string().min(5).max(300),
  description: z.string().max(10_000).default(''),
  severity: z.enum(['sev1','sev2','sev3','sev4']),
  assetId: uuidish.nullish(),
  assetIds: z.array(uuidish).max(20).default([]),
  siteId: uuidish.nullish(),
  ownerId: uuidish.nullish(),
}).strict();

const updateIncidentSchema = z.object({
  title: z.string().min(5).max(300).optional(),
  description: z.string().max(10_000).optional(),
  severity: z.enum(['sev1','sev2','sev3','sev4']).optional(),
  ownerId: uuidish.nullish().optional(),
  assetIds: z.array(uuidish).max(20).optional(),
  expectedVersion: z.number().int().min(0),
}).strict();

const commentSchema = z.object({ body: z.string().min(1).max(10_000) }).strict();
const assignSchema = z.object({ ownerId: uuidish.nullish() }).strict();

export function incidentRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, clock } = deps;

  app.get('/api/incidents', async (req) => {
    const ctx = requirePerm(req, deps, 'incidents:read');
    const q = parse(z.object({
      status: z.enum(['open','acknowledged','investigating','mitigated','resolved','closed']).optional(),
      open: z.enum(['true','false']).optional(),
      severity: z.enum(['sev1','sev2','sev3','sev4']).optional(),
      siteId: uuidish.optional(),
      assetId: uuidish.optional(),
      ownerId: uuidish.optional(),
      escalated: z.enum(['true','false']).optional(),
      search: z.string().max(200).optional(),
      from: z.coerce.number().int().optional(),
      to: z.coerce.number().int().optional(),
      ...pagination,
      sort: z.enum(['created_at','severity','status','updated_at']).default('created_at'),
      order: z.enum(['asc','desc']).default('desc'),
    }), req.query);

    const where = ['i.org_id = ?'];
    const params: unknown[] = [ctx.orgId];
    if (q.status) { where.push('i.status = ?'); params.push(q.status); }
    if (q.open === 'true') where.push(`i.status IN ('open','acknowledged','investigating','mitigated')`);
    if (q.open === 'false') where.push(`i.status IN ('resolved','closed')`);
    if (q.severity) { where.push('i.severity = ?'); params.push(q.severity); }
    if (q.siteId) { where.push('i.site_id = ?'); params.push(q.siteId); }
    if (q.assetId) {
      where.push(`(i.asset_id = ? OR EXISTS (SELECT 1 FROM incident_assets ia WHERE ia.incident_id = i.id AND ia.asset_id = ?))`);
      params.push(q.assetId, q.assetId);
    }
    if (q.ownerId) { where.push('i.owner_id = ?'); params.push(q.ownerId); }
    if (q.escalated === 'true') where.push('i.escalated = 1');
    if (q.escalated === 'false') where.push('i.escalated = 0');
    if (q.search) {
      where.push('(i.title LIKE ? OR i.number LIKE ? OR i.description LIKE ?)');
      const like = `%${q.search.replace(/[%_]/g, (m) => `\\${m}`)}%`;
      params.push(like, like, like);
    }
    if (q.from !== undefined) { where.push('i.created_at >= ?'); params.push(q.from); }
    if (q.to !== undefined) { where.push('i.created_at <= ?'); params.push(q.to); }
    const clause = where.join(' AND ');
    const total = Number(db.get(`SELECT COUNT(*) AS c FROM incidents i WHERE ${clause}`, ...params)?.c ?? 0);
    const sortMap: Record<string, string> = {
      created_at: 'i.created_at',
      severity: `CASE i.severity WHEN 'sev1' THEN 0 WHEN 'sev2' THEN 1 WHEN 'sev3' THEN 2 ELSE 3 END`,
      status: 'i.status',
      updated_at: 'i.updated_at',
    };
    const sortCol = sortMap[String(q.sort)] ?? 'i.created_at';
    const rows = db.all(
      `SELECT i.*, u.name AS owner_name, a.name AS asset_name, s.name AS site_name
         FROM incidents i
         LEFT JOIN users u ON u.id = i.owner_id
         LEFT JOIN assets a ON a.id = i.asset_id
         LEFT JOIN sites s ON s.id = i.site_id
        WHERE ${clause}
        ORDER BY ${sortCol} ${q.order === 'asc' ? 'ASC' : 'DESC'}, i.id ASC
        LIMIT ? OFFSET ?`,
      ...params, q.limit, q.offset);
    return { rows: rows.map((r) => incidentDto(db, clock, r)), total, limit: q.limit, offset: q.offset };
  });

  app.post('/api/incidents', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'incidents:write');
    const body = parse(createIncidentSchema, req.body);
    const now = clock.now();

    // Resolve + validate the primary asset (derive site/region from it).
    let assetId = body.assetId ?? null;
    let siteId = body.siteId ?? null;
    let regionId: string | null = null;
    if (assetId) {
      const asset = db.get('SELECT id, site_id, status FROM assets WHERE id = ? AND org_id = ?', assetId, ctx.orgId);
      if (!asset) throw notFound('Asset not found in your organization');
      const site = db.get('SELECT region_id FROM sites WHERE id = ?', asset.site_id);
      siteId = String(asset.site_id);
      regionId = site ? String(site.region_id) : null;
    } else if (siteId) {
      const site = db.get('SELECT id, region_id FROM sites WHERE id = ? AND org_id = ?', siteId, ctx.orgId);
      if (!site) throw notFound('Site not found in your organization');
      regionId = String(site.region_id);
    }

    const extraAssetIds = [...new Set(body.assetIds)].filter((a) => a !== assetId);
    for (const aid of extraAssetIds) {
      const a = db.get('SELECT 1 AS x FROM assets WHERE id = ? AND org_id = ?', aid, ctx.orgId);
      if (!a) throw notFound(`Asset ${aid} not found in your organization`);
    }
    if (body.ownerId) {
      const m = db.get('SELECT 1 AS x FROM memberships WHERE user_id = ? AND org_id = ?', body.ownerId, ctx.orgId);
      if (!m) throw badRequest('Owner must be a member of your organization');
    }

    const dedupeKey = dedupeFingerprint({
      orgId: ctx.orgId, siteId, severity: body.severity, title: body.title,
    });
    const duplicate = db.get(
      `SELECT id, number FROM incidents WHERE org_id = ? AND dedupe_key = ? AND status <> 'closed'`,
      ctx.orgId, dedupeKey);

    const id = newId('inc');
    const seq = db.nextSequence(ctx.orgId, 'incident');
    const number = `INC-${String(seq).padStart(4, '0')}`;

    db.tx(() => {
      db.run(
        `INSERT INTO incidents (id, org_id, number, title, description, severity, status, asset_id, site_id,
                                region_id, reporter_id, owner_id, dedupe_key, duplicate_of, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, ctx.orgId, number, body.title.trim(), body.description, body.severity,
        assetId, siteId, regionId, ctx.userId, body.ownerId ?? null,
        // The claim on dedupe_key is held only by the first open incident; a
        // detected duplicate links via duplicate_of and leaves the key free
        // (UNIQUE(org_id, dedupe_key) would otherwise reject the insert).
        duplicate ? null : dedupeKey, duplicate ? String(duplicate.id) : null, now, now);

      const allAssets = assetId ? [assetId, ...extraAssetIds] : extraAssetIds;
      for (const aid of allAssets) {
        db.run('INSERT INTO incident_assets (org_id, incident_id, asset_id) VALUES (?, ?, ?)', ctx.orgId, id, aid);
      }

      addIncidentEvent(db, clock, ctx.orgId, id, 'created', ctx.userId, {
        title: body.title, severity: body.severity, asset_id: assetId, site_id: siteId,
      });
      if (duplicate) {
        addIncidentEvent(db, clock, ctx.orgId, id, 'duplicate_linked', ctx.userId, {
          duplicate_of: String(duplicate.id), duplicate_number: duplicate.number,
        });
      }

      // SLA tracking initialized from creation time + org policy.
      ensureSlaRow(db, clock, { incidentId: id, orgId: ctx.orgId, severity: body.severity, createdAt: now });

      // Asset status side-effect: sev1/sev2 degrade an operational asset.
      if (assetId) {
        const asset = db.get('SELECT status FROM assets WHERE id = ?', assetId);
        const others = Number(db.get(
          `SELECT COUNT(*) AS c FROM incidents WHERE org_id = ? AND asset_id = ? AND status IN ('open','acknowledged','investigating','mitigated') AND id <> ?`,
          ctx.orgId, assetId, id)?.c ?? 0);
        const next = assetStatusForIncident(String(asset?.status ?? 'operational'), body.severity as Severity, 'degrade', others);
        if (next) {
          db.run('UPDATE assets SET status = ?, updated_at = ? WHERE id = ?', next, now, assetId);
          addIncidentEvent(db, clock, ctx.orgId, id, 'sla_note', null, {
            kind: 'asset_status_changed', asset_id: assetId, from: asset?.status, to: next,
          });
        }
      }

      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: 'incident.created', resourceType: 'incident', resourceId: id,
        after: { number, title: body.title, severity: body.severity, duplicate_of: duplicate?.id ?? null },
        requestId: ctx.requestId, ip: ctx.ip, createdAt: now,
      });
    });

    publishChange(deps, ctx, 'incident.created', { id, number, severity: body.severity, duplicate_of: duplicate?.id ?? null });
    const row = getIncidentOrFail(db, ctx.orgId, id);
    return reply.code(201).send({ ...incidentDto(db, clock, row), duplicate_of: duplicate ? { id: duplicate.id, number: duplicate.number } : null });
  });

  app.get('/api/incidents/:id', async (req) => {
    const ctx = requirePerm(req, deps, 'incidents:read');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const row = getIncidentOrFail(db, ctx.orgId, id);
    const workOrders = db.all(
      `SELECT id, number, title, status, priority, assignee_id, due_at FROM work_orders
        WHERE org_id = ? AND incident_id = ? ORDER BY created_at`, ctx.orgId, id);
    return { ...incidentDto(db, clock, row), timeline: incidentTimeline(db, id), work_orders: workOrders };
  });

  app.patch('/api/incidents/:id', async (req) => {
    const ctx = requireWrite(req, deps, 'incidents:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(updateIncidentSchema, req.body);
    const before = db.get('SELECT * FROM incidents WHERE id = ? AND org_id = ?', id, ctx.orgId);
    if (!before) throw notFound('Incident not found');
    if (Number(before.version) !== body.expectedVersion) {
      throw conflict('Incident was modified concurrently (version mismatch)', 'version_conflict', { currentVersion: before.version });
    }
    if (body.ownerId) {
      const m = db.get('SELECT 1 AS x FROM memberships WHERE user_id = ? AND org_id = ?', body.ownerId, ctx.orgId);
      if (!m) throw badRequest('Owner must be a member of your organization');
    }
    if (body.assetIds) {
      for (const aid of body.assetIds) {
        const a = db.get('SELECT 1 AS x FROM assets WHERE id = ? AND org_id = ?', aid, ctx.orgId);
        if (!a) throw notFound(`Asset ${aid} not found in your organization`);
      }
    }
    const now = clock.now();
    db.tx(() => {
      const sets: string[] = ['version = version + 1', 'updated_at = ?'];
      const params: unknown[] = [now];
      if (body.title !== undefined) { sets.push('title = ?'); params.push(body.title.trim()); }
      if (body.description !== undefined) { sets.push('description = ?'); params.push(body.description); }
      if (body.severity !== undefined && body.severity !== before.severity) {
        sets.push('severity = ?'); params.push(body.severity);
      }
      if ('ownerId' in body) { sets.push('owner_id = ?'); params.push(body.ownerId ?? null); }
      const res = db.run(
        `UPDATE incidents SET ${sets.join(', ')} WHERE id = ? AND org_id = ? AND version = ?`,
        ...params, id, ctx.orgId, body.expectedVersion);
      if (Number(res.changes) !== 1) {
        throw conflict('Incident was modified concurrently (version mismatch)', 'version_conflict');
      }
      if (body.assetIds) {
        db.run('DELETE FROM incident_assets WHERE incident_id = ? AND org_id = ?', id, ctx.orgId);
        for (const aid of body.assetIds) {
          db.run('INSERT INTO incident_assets (org_id, incident_id, asset_id) VALUES (?, ?, ?)', ctx.orgId, id, aid);
        }
      }
      if (body.severity && body.severity !== before.severity) {
        addIncidentEvent(db, clock, ctx.orgId, id, 'severity_changed', ctx.userId, { from: before.severity, to: body.severity });
      }
      if ('ownerId' in body && body.ownerId !== before.owner_id) {
        addIncidentEvent(db, clock, ctx.orgId, id, body.ownerId ? 'assigned' : 'unassigned', ctx.userId, {
          owner_id: body.ownerId ?? null, previous_owner_id: before.owner_id,
        });
      }
      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: 'incident.updated', resourceType: 'incident', resourceId: id,
        before: { title: before.title, severity: before.severity, owner_id: before.owner_id },
        after: body, requestId: ctx.requestId, ip: ctx.ip, createdAt: now,
      });
    });
    publishChange(deps, ctx, 'incident.updated', { id });
    return incidentDto(db, clock, getIncidentOrFail(db, ctx.orgId, id));
  });

  app.post('/api/incidents/:id/comments', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'incidents:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(commentSchema, req.body);
    getIncidentOrFail(db, ctx.orgId, id);
    db.tx(() => {
      addIncidentEvent(db, clock, ctx.orgId, id, 'comment', ctx.userId, { body: body.body });
      db.run('UPDATE incidents SET updated_at = ? WHERE id = ?', clock.now(), id);
    });
    publishChange(deps, ctx, 'incident.updated', { id });
    return reply.code(201).send({ ok: true });
  });

  app.post('/api/incidents/:id/assign', async (req) => {
    const ctx = requireWrite(req, deps, 'incidents:triage');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(assignSchema, req.body);
    const before = getIncidentOrFail(db, ctx.orgId, id);
    if (body.ownerId) {
      const m = db.get('SELECT 1 AS x FROM memberships WHERE user_id = ? AND org_id = ?', body.ownerId, ctx.orgId);
      if (!m) throw badRequest('Owner must be a member of your organization');
    }
    db.tx(() => {
      db.run('UPDATE incidents SET owner_id = ?, updated_at = ? WHERE id = ? AND org_id = ?',
        body.ownerId ?? null, clock.now(), id, ctx.orgId);
      addIncidentEvent(db, clock, ctx.orgId, id, body.ownerId ? 'assigned' : 'unassigned', ctx.userId, {
        owner_id: body.ownerId ?? null, previous_owner_id: before.owner_id,
      });
      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: body.ownerId ? 'incident.assigned' : 'incident.unassigned',
        resourceType: 'incident', resourceId: id,
        before: { owner_id: before.owner_id }, after: { owner_id: body.ownerId ?? null },
        requestId: ctx.requestId, ip: ctx.ip, createdAt: clock.now(),
      });
    });
    publishChange(deps, ctx, 'incident.updated', { id });
    return incidentDto(db, clock, getIncidentOrFail(db, ctx.orgId, id));
  });

  // Dashboard counters used by the operations overview.
  app.get('/api/incidents/summary', async (req) => {
    const ctx = requirePerm(req, deps, 'incidents:read');
    const byStatus = db.all(
      'SELECT status, COUNT(*) AS c FROM incidents WHERE org_id = ? GROUP BY status', ctx.orgId);
    const openBySeverity = db.all(
      `SELECT severity, COUNT(*) AS c FROM incidents
        WHERE org_id = ? AND status IN ('open','acknowledged','investigating','mitigated')
        GROUP BY severity`, ctx.orgId);
    const escalated = Number(db.get(
      `SELECT COUNT(*) AS c FROM incidents WHERE org_id = ? AND escalated = 1 AND status <> 'closed'`, ctx.orgId)?.c ?? 0);
    const unacked = Number(db.get(
      `SELECT COUNT(*) AS c FROM incidents WHERE org_id = ? AND status = 'open'`, ctx.orgId)?.c ?? 0);
    const last24h = clock.now() - 24 * 60 * 60 * 1000;
    const created24h = Number(db.get(
      'SELECT COUNT(*) AS c FROM incidents WHERE org_id = ? AND created_at >= ?', ctx.orgId, last24h)?.c ?? 0);
    return { by_status: byStatus, open_by_severity: openBySeverity, escalated, unacknowledged: unacked, created_last_24h: created24h };
  });
}