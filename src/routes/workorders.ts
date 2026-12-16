import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../http.ts';
import { requirePerm, requireWrite } from '../http.ts';
import { parse, uuidish, pagination } from '../validate.ts';
import { notFound, badRequest, conflict, forbidden } from '../errors.ts';
import { newId } from '../ids.ts';
import { recordAudit } from '../audit.ts';
import { publishChange, audit, idempotencyKey } from './helpers.ts';
import { withIdempotency } from '../services/idempotency.ts';
import { assertWoOrg, woDto, bumpVersion, setRequiredSkills, createWorkOrder } from '../services/workorders.ts';
import { assertWorkOrderTransition, type WorkOrderStatus } from '../state/workorder.ts';
import { consumeActiveForWorkOrder, releaseActiveForWorkOrder } from '../services/inventory.ts';
import { addIncidentEvent } from '../services/incidents-common.ts';
import { recommendForWorkOrder } from '../services/dispatch.ts';
import type { Permission } from '../rbac.ts';

const createWoSchema = z.object({
  title: z.string().min(3).max(300),
  description: z.string().max(10_000).optional(),
  priority: z.enum(['low','medium','high','urgent']).default('medium'),
  incidentId: uuidish.nullish(),
  assetId: uuidish.nullish(),
  dueAt: z.number().int().positive().nullish(),
  scheduledStart: z.number().int().positive().nullish(),
  scheduledEnd: z.number().int().positive().nullish(),
  assigneeId: uuidish.nullish(),
  checklist: z.array(z.string().min(1).max(300)).max(50).optional(),
  requiredSkills: z.array(z.string().min(1).max(60)).max(10).optional(),
}).strict();

const patchWoSchema = z.object({
  title: z.string().min(3).max(300).optional(),
  description: z.string().max(10_000).optional(),
  priority: z.enum(['low','medium','high','urgent']).optional(),
  dueAt: z.number().int().positive().nullish(),
  scheduledStart: z.number().int().positive().nullish(),
  scheduledEnd: z.number().int().positive().nullish(),
  requiredSkills: z.array(z.string().min(1).max(60)).max(10).optional(),
  expectedVersion: z.number().int().min(0),
}).strict();

const transitionSchema = z.object({
  to: z.enum(['draft','assigned','scheduled','in_progress','completed','approved','rejected','cancelled']),
  assigneeId: uuidish.nullish(),
  note: z.string().max(4000).optional(),
  completionNotes: z.string().max(10_000).optional(),
  rejectionReason: z.string().min(3).max(2000).optional(),
  cancellationReason: z.string().min(3).max(2000).optional(),
}).strict();

const assignSchema = z.object({ assigneeId: uuidish.nullish(), note: z.string().max(1000).optional() }).strict();
const checklistAddSchema = z.object({ label: z.string().min(1).max(300) }).strict();
const checklistPatchSchema = z.object({ done: z.boolean() }).strict();
const evidenceSchema = z.object({
  kind: z.enum(['note','photo','document','measurement']),
  label: z.string().min(1).max(200),
  data: z.string().min(1).max(10_000),
}).strict();

function isEngineerRole(role: string): boolean {
  return role === 'engineer';
}

export function workOrderRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, clock } = deps;

  app.get('/api/work-orders', async (req) => {
    const ctx = requirePerm(req, deps, 'workorders:read');
    const q = parse(z.object({
      status: z.enum(['draft','assigned','scheduled','in_progress','completed','approved','rejected','cancelled']).optional(),
      priority: z.enum(['low','medium','high','urgent']).optional(),
      assigneeId: uuidish.optional(),
      incidentId: uuidish.optional(),
      siteId: uuidish.optional(),
      regionId: uuidish.optional(),
      search: z.string().max(200).optional(),
      overdue: z.enum(['true']).optional(),
      dueBefore: z.coerce.number().int().optional(),
      from: z.coerce.number().int().optional(),
      to: z.coerce.number().int().optional(),
      ...pagination,
      sort: z.enum(['created_at','due_at','priority','status']).default('created_at'),
      order: z.enum(['asc','desc']).default('asc'),
    }), req.query);

    const where = ['w.org_id = ?'];
    const params: unknown[] = [ctx.orgId];
    // Engineers see only the work assigned to them (mirrors the detail-route restriction).
    if (isEngineerRole(ctx.role)) { where.push('w.assignee_id = ?'); params.push(ctx.userId); }
    if (q.status) { where.push('w.status = ?'); params.push(q.status); }
    if (q.priority) { where.push('w.priority = ?'); params.push(q.priority); }
    if (q.assigneeId) { where.push('w.assignee_id = ?'); params.push(q.assigneeId); }
    if (q.incidentId) { where.push('w.incident_id = ?'); params.push(q.incidentId); }
    if (q.siteId) { where.push('w.site_id = ?'); params.push(q.siteId); }
    if (q.regionId) { where.push('w.region_id = ?'); params.push(q.regionId); }
    if (q.search) {
      where.push('(w.title LIKE ? OR w.number LIKE ?)');
      const like = `%${q.search.replace(/[%_]/g, (m) => `\\${m}`)}%`;
      params.push(like, like);
    }
    if (q.overdue === 'true') {
      where.push(`w.due_at IS NOT NULL AND w.due_at < ? AND w.status NOT IN ('approved','cancelled','rejected')`);
      params.push(clock.now());
    }
    if (q.dueBefore !== undefined) { where.push('w.due_at IS NOT NULL AND w.due_at <= ?'); params.push(q.dueBefore); }
    if (q.from !== undefined) { where.push('w.created_at >= ?'); params.push(q.from); }
    if (q.to !== undefined) { where.push('w.created_at <= ?'); params.push(q.to); }
    const clause = where.join(' AND ');
    const total = Number(db.get(`SELECT COUNT(*) AS c FROM work_orders w WHERE ${clause}`, ...params)?.c ?? 0);
    const sortMap: Record<string, string> = {
      created_at: 'w.created_at',
      due_at: 'w.due_at',
      priority: `CASE w.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`,
      status: 'w.status',
    };
    const rows = db.all(
      `SELECT w.*, u.name AS assignee_name, i.number AS incident_number, a.name AS asset_name,
              (SELECT COUNT(*) FROM work_order_checklist c WHERE c.work_order_id = w.id AND c.done = 1) AS checklist_done,
              (SELECT COUNT(*) FROM work_order_checklist c WHERE c.work_order_id = w.id) AS checklist_total
         FROM work_orders w
         LEFT JOIN users u ON u.id = w.assignee_id
         LEFT JOIN incidents i ON i.id = w.incident_id
         LEFT JOIN assets a ON a.id = w.asset_id
        WHERE ${clause}
        ORDER BY ${sortMap[String(q.sort)] ?? 'w.created_at'} ${q.order === 'desc' ? 'DESC' : 'ASC'}, w.id ASC
        LIMIT ? OFFSET ?`,
      ...params, q.limit, q.offset);
    return { rows, total, limit: q.limit, offset: q.offset };
  });

  app.post('/api/work-orders', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'workorders:write');
    const body = parse(createWoSchema, req.body);
    const key = idempotencyKey(req);
    const result = withIdempotency(db, clock, {
      orgId: ctx.orgId,
      scope: 'workorder.create',
      key,
      userId: ctx.userId,
      request: body,
      fn: () => {
        const wo = createWorkOrder(db, clock, ctx, {
          title: body.title,
          description: body.description,
          priority: body.priority ?? 'medium',
          incidentId: body.incidentId ?? null,
          assetId: body.assetId ?? null,
          dueAt: body.dueAt ?? null,
          scheduledStart: body.scheduledStart ?? null,
          scheduledEnd: body.scheduledEnd ?? null,
          assigneeId: body.assigneeId ?? null,
          checklist: body.checklist,
          requiredSkills: body.requiredSkills,
        });
        return { status: 201, body: wo };
      },
    });
    const wo = result.body as Record<string, unknown>;
    audit(deps, ctx, { action: 'workorder.created', resourceType: 'work_order', resourceId: String(wo.id), after: { number: wo.number, title: wo.title } });
    publishChange(deps, ctx, 'workorder.created', { id: wo.id, number: wo.number });
    return reply.code(result.status).send(wo);
  });

  app.get('/api/work-orders/:id', async (req) => {
    const ctx = requirePerm(req, deps, 'workorders:read');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const row = assertWoOrg(db, ctx.orgId, id);
    // Engineers may only see their own work orders in detail.
    if (isEngineerRole(ctx.role) && row.assignee_id && String(row.assignee_id) !== ctx.userId) {
      throw forbidden('Engineers can only view work orders assigned to them');
    }
    return woDto(db, row);
  });

  app.patch('/api/work-orders/:id', async (req) => {
    const ctx = requireWrite(req, deps, 'workorders:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(patchWoSchema, req.body);
    const before = assertWoOrg(db, ctx.orgId, id);
    const terminal = ['approved', 'cancelled'];
    if (terminal.includes(String(before.status))) {
      throw conflict(`Cannot edit a ${before.status} work order`, 'wo_terminal');
    }
    db.tx(() => {
      bumpVersion(db, before, body.expectedVersion, clock.now());
      const sets: string[] = ['updated_at = ?'];
      const params: unknown[] = [clock.now()];
      if (body.title !== undefined) { sets.push('title = ?'); params.push(body.title.trim()); }
      if (body.description !== undefined) { sets.push('description = ?'); params.push(body.description); }
      if (body.priority !== undefined) { sets.push('priority = ?'); params.push(body.priority); }
      if ('dueAt' in body) { sets.push('due_at = ?'); params.push(body.dueAt ?? null); }
      if ('scheduledStart' in body) { sets.push('scheduled_start = ?'); params.push(body.scheduledStart ?? null); }
      if ('scheduledEnd' in body) { sets.push('scheduled_end = ?'); params.push(body.scheduledEnd ?? null); }
      db.run(`UPDATE work_orders SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
      if (body.requiredSkills) setRequiredSkills(db, ctx.orgId, id, body.requiredSkills);
    });
    audit(deps, ctx, {
      action: 'workorder.updated', resourceType: 'work_order', resourceId: id,
      before: { title: before.title, priority: before.priority }, after: body,
    });
    publishChange(deps, ctx, 'workorder.updated', { id });
    return woDto(db, assertWoOrg(db, ctx.orgId, id));
  });

  app.post('/api/work-orders/:id/assign', async (req) => {
    const ctx = requireWrite(req, deps, 'workorders:assign');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(assignSchema, req.body);
    const before = assertWoOrg(db, ctx.orgId, id);
    const status = String(before.status);
    if (!['draft','assigned','scheduled','rejected'].includes(status)) {
      throw conflict(`Cannot assign a work order in status '${status}'`, 'wo_invalid_state');
    }
    if (body.assigneeId) {
      const m = db.get(
        "SELECT 1 AS x FROM memberships WHERE user_id = ? AND org_id = ? AND role IN ('engineer','ops_manager','admin')",
        body.assigneeId, ctx.orgId);
      if (!m) throw badRequest('Assignee must be an engineer-level member of your organization');
    }
    const now = clock.now();
    db.tx(() => {
      bumpVersion(db, before, Number(before.version), now); // internal bump for assign
      db.run('UPDATE work_orders SET assignee_id = ?, updated_at = ? WHERE id = ?', body.assigneeId ?? null, now, id);
      // draft + assignee → assigned
      if (status === 'draft' && body.assigneeId) {
        db.run("UPDATE work_orders SET status = 'assigned' WHERE id = ?", id);
        db.run(
          `INSERT INTO work_order_status_history (id, org_id, work_order_id, from_status, to_status, actor_id, note, at)
           VALUES (?, ?, ?, 'draft', 'assigned', ?, ?, ?)`,
          newId('wsh'), ctx.orgId, id, ctx.userId, body.note ?? 'assigned', now);
      }
      db.run(
        `INSERT INTO work_order_status_history (id, org_id, work_order_id, from_status, to_status, actor_id, note, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        newId('wsh'), ctx.orgId, id, status, status, ctx.userId,
        body.assigneeId ? `assigned to ${body.assigneeId}${body.note ? ': ' + body.note : ''}` : 'unassigned', now);
      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: 'workorder.assigned', resourceType: 'work_order', resourceId: id,
        before: { assignee_id: before.assignee_id }, after: { assignee_id: body.assigneeId ?? null },
        requestId: ctx.requestId, ip: ctx.ip, createdAt: now,
      });
    });
    publishChange(deps, ctx, 'workorder.updated', { id });
    return woDto(db, assertWoOrg(db, ctx.orgId, id));
  });

  app.post('/api/work-orders/:id/transitions', async (req) => {
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(transitionSchema, req.body);
    // Permission depends on the target status; resolve it BEFORE touching data.
    const perm: Permission =
      body.to === 'completed' || body.to === 'in_progress' ? 'workorders:execute'
      : body.to === 'approved' || body.to === 'rejected' ? 'workorders:approve'
      : 'workorders:write';
    const ctx = requireWrite(req, deps, perm);
    const before = assertWoOrg(db, ctx.orgId, id);
    const from = String(before.status) as WorkOrderStatus;
    assertWorkOrderTransition(from, body.to);
    return executeTransition(ctx, id, from, body);
  });

  function executeTransition(
    ctx: ReturnType<typeof requireWrite>,
    id: string,
    from: WorkOrderStatus,
    body: z.infer<typeof transitionSchema>,
  ) {
    const row = assertWoOrg(db, ctx.orgId, id);
    const now = clock.now();

    if (body.to === 'in_progress' && !row.assignee_id) {
      throw badRequest('Cannot start a work order without an assignee', 'assignee_required');
    }
    if (isEngineerRole(ctx.role) && String(row.assignee_id) !== ctx.userId && body.to !== 'cancelled') {
      throw forbidden('Engineers can only transition their own work orders');
    }
    if (body.to === 'scheduled' && !row.scheduled_start) {
      throw badRequest('Scheduling requires scheduled_start — set it via PATCH first', 'schedule_required');
    }
    if (body.to === 'completed') {
      if (!body.completionNotes?.trim() && !String(row.completion_notes ?? '').trim()) {
        throw badRequest('Completion requires completion notes', 'completion_notes_required');
      }
      const pending = Number(db.get(
        'SELECT COUNT(*) AS c FROM work_order_checklist WHERE work_order_id = ? AND done = 0', id)?.c ?? 0);
      if (pending > 0) {
        throw badRequest(`Cannot complete: ${pending} checklist item(s) still outstanding`, 'checklist_incomplete', { pending });
      }
    }
    if ((body.to === 'approved' || body.to === 'rejected') && row.assignee_id && String(row.assignee_id) === ctx.userId) {
      throw forbidden('Separation of duties: the assignee cannot approve or reject their own work order');
    }
    if (body.to === 'rejected' && !body.rejectionReason?.trim()) {
      throw badRequest('Rejection requires a reason', 'rejection_reason_required');
    }
    if (body.to === 'cancelled' && !body.cancellationReason?.trim()) {
      throw badRequest('Cancellation requires a reason', 'cancellation_reason_required');
    }

    const actor = { orgId: ctx.orgId, actorId: ctx.userId };
    db.tx(() => {
      bumpVersion(db, row, Number(row.version), now);
      const sets = ['status = ?', 'updated_at = ?'];
      const params: unknown[] = [body.to, now];
      if (body.to === 'in_progress') { sets.push('started_at = ?'); params.push(now); }
      if (body.to === 'completed') {
        sets.push('completed_at = ?', 'completion_notes = ?');
        params.push(now, body.completionNotes?.trim() ?? String(row.completion_notes ?? ''));
      }
      if (body.to === 'approved' || body.to === 'rejected') {
        sets.push('decided_at = ?', 'approved_by_id = ?');
        params.push(now, ctx.userId);
        if (body.to === 'rejected') { sets.push('rejection_reason = ?'); params.push(body.rejectionReason!.trim()); }
      }
      if (body.to === 'cancelled') {
        sets.push('cancellation_reason = ?', 'decided_at = ?');
        params.push(body.cancellationReason!.trim(), now);
      }
      // bumpVersion above already performed the OCC check and incremented
      // the version; this UPDATE must not re-check the stale pre-bump value.
      const res = db.run(
        `UPDATE work_orders SET ${sets.join(', ')} WHERE id = ?`,
        ...params, id);
      if (Number(res.changes) !== 1) {
        throw conflict('Work order was modified concurrently (version mismatch)', 'version_conflict');
      }

      // Inventory rules on completion / cancellation.
      if (body.to === 'completed') {
        consumeActiveForWorkOrder(db, clock, actor, id);
      }
      if (body.to === 'cancelled' || body.to === 'rejected') {
        releaseActiveForWorkOrder(db, clock, actor, id);
      }

      db.run(
        `INSERT INTO work_order_status_history (id, org_id, work_order_id, from_status, to_status, actor_id, note, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        newId('wsh'), ctx.orgId, id, from, body.to, ctx.userId, body.note ?? null, now);

      if (row.incident_id) {
        addIncidentEvent(db, clock, ctx.orgId, String(row.incident_id), 'workorder_created', ctx.userId, {
          kind: 'status', work_order_id: id, from, to: body.to,
        });
      }

      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: `workorder.${body.to}`, resourceType: 'work_order', resourceId: id,
        before: { status: from },
        after: { status: body.to, note: body.note ?? null, completion_notes: body.completionNotes ?? null },
        requestId: ctx.requestId, ip: ctx.ip, createdAt: now,
      });
    });

    publishChange(deps, ctx, 'workorder.updated', { id, status: body.to });
    return woDto(db, assertWoOrg(db, ctx.orgId, id));
  }

  // ---------- checklist ----------

  app.post('/api/work-orders/:id/checklist', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'workorders:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(checklistAddSchema, req.body);
    const row = assertWoOrg(db, ctx.orgId, id);
    if (['completed','approved','cancelled'].includes(String(row.status))) {
      throw conflict('Checklist is locked for this work order', 'wo_terminal');
    }
    const max = db.get('SELECT COALESCE(MAX(position), -1) AS m FROM work_order_checklist WHERE work_order_id = ?', id);
    const itemId = newId('wcl');
    db.run(
      'INSERT INTO work_order_checklist (id, org_id, work_order_id, position, label, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      itemId, ctx.orgId, id, Number(max?.m ?? -1) + 1, body.label.trim(), clock.now());
    publishChange(deps, ctx, 'workorder.updated', { id });
    return reply.code(201).send(db.get('SELECT * FROM work_order_checklist WHERE id = ?', itemId));
  });

  app.patch('/api/work-orders/:id/checklist/:itemId', async (req) => {
    const ctx = requireWrite(req, deps, 'workorders:execute');
    const { id, itemId } = parse(z.object({ id: uuidish, itemId: uuidish }), req.params);
    const body = parse(checklistPatchSchema, req.body);
    const row = assertWoOrg(db, ctx.orgId, id);
    if (['approved','cancelled'].includes(String(row.status))) {
      throw conflict('Checklist is locked for this work order', 'wo_terminal');
    }
    const item = db.get('SELECT * FROM work_order_checklist WHERE id = ? AND work_order_id = ? AND org_id = ?', itemId, id, ctx.orgId);
    if (!item) throw notFound('Checklist item not found');
    if (isEngineerRole(ctx.role) && String(row.assignee_id) !== ctx.userId) {
      throw forbidden('Engineers can only update checklists on their own work orders');
    }
    const now = clock.now();
    db.run(
      'UPDATE work_order_checklist SET done = ?, done_by_id = ?, done_at = ? WHERE id = ?',
      body.done ? 1 : 0, body.done ? ctx.userId : null, body.done ? now : null, itemId);
    audit(deps, ctx, {
      action: 'workorder.checklist_updated', resourceType: 'work_order', resourceId: id,
      after: { item_id: itemId, label: item.label, done: body.done },
    });
    publishChange(deps, ctx, 'workorder.updated', { id });
    return db.get('SELECT * FROM work_order_checklist WHERE id = ?', itemId);
  });

  app.delete('/api/work-orders/:id/checklist/:itemId', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'workorders:write');
    const { id, itemId } = parse(z.object({ id: uuidish, itemId: uuidish }), req.params);
    const row = assertWoOrg(db, ctx.orgId, id);
    if (['completed','approved','cancelled'].includes(String(row.status))) {
      throw conflict('Checklist is locked for this work order', 'wo_terminal');
    }
    const res = db.run('DELETE FROM work_order_checklist WHERE id = ? AND work_order_id = ? AND org_id = ? AND done = 0',
      itemId, id, ctx.orgId);
    if (Number(res.changes) === 0) throw notFound('Checklist item not found (or already done)');
    reply.code(204);
  });

  // ---------- evidence ----------

  app.post('/api/work-orders/:id/evidence', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'workorders:execute');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(evidenceSchema, req.body);
    const row = assertWoOrg(db, ctx.orgId, id);
    if (isEngineerRole(ctx.role) && String(row.assignee_id) !== ctx.userId) {
      throw forbidden('Engineers can only add evidence to their own work orders');
    }
    if (!['in_progress','completed'].includes(String(row.status))) {
      throw conflict('Evidence can only be added while in progress or completed', 'wo_invalid_state');
    }
    const eid = newId('eve');
    db.run(
      `INSERT INTO work_order_evidence (id, org_id, work_order_id, kind, label, data, created_by_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      eid, ctx.orgId, id, body.kind, body.label, body.data, ctx.userId, clock.now());
    audit(deps, ctx, {
      action: 'workorder.evidence_added', resourceType: 'work_order', resourceId: id,
      after: { kind: body.kind, label: body.label },
    });
    publishChange(deps, ctx, 'workorder.updated', { id });
    return reply.code(201).send(db.get('SELECT * FROM work_order_evidence WHERE id = ?', eid));
  });

  // ---------- recommendations ----------

  app.get('/api/work-orders/:id/recommendations', async (req) => {
    const ctx = requirePerm(req, deps, 'workorders:assign');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const row = assertWoOrg(db, ctx.orgId, id);
    const recs = recommendForWorkOrder(db, clock, ctx.orgId, row);
    return { work_order_id: id, recommendations: recs };
  });
}