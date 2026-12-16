import type { Db } from '../db.ts';
import type { Clock } from '../clock.ts';
import type { AuthContext } from '../sessions.ts';
import { newId } from '../ids.ts';
import { notFound, badRequest, conflict } from '../errors.ts';
import { addIncidentEvent } from './incidents-common.ts';
import type { Priority } from '../state/workorder.ts';

export interface CreateWorkOrderInput {
  title: string;
  description?: string;
  priority: Priority;
  incidentId?: string | null;
  assetId?: string | null;
  dueAt?: number | null;
  scheduledStart?: number | null;
  scheduledEnd?: number | null;
  assigneeId?: string | null;
  checklist?: string[];
  requiredSkills?: string[];
}

/** Resolve site/region for a work order from its asset or incident. */
export function resolveLocation(db: Db, orgId: string, input: { assetId?: string | null; incidentId?: string | null }): { siteId: string | null; regionId: string | null } {
  if (input.assetId) {
    const row = db.get(
      `SELECT a.site_id, s.region_id FROM assets a JOIN sites s ON s.id = a.site_id WHERE a.id = ? AND a.org_id = ?`,
      input.assetId, orgId);
    if (!row) throw notFound('Asset not found in your organization');
    return { siteId: String(row.site_id), regionId: String(row.region_id) };
  }
  if (input.incidentId) {
    const row = db.get('SELECT site_id, region_id FROM incidents WHERE id = ? AND org_id = ?', input.incidentId, orgId);
    if (!row) throw notFound('Incident not found');
    return { siteId: row.site_id ? String(row.site_id) : null, regionId: row.region_id ? String(row.region_id) : null };
  }
  return { siteId: null, regionId: null };
}

export function createWorkOrder(db: Db, clock: Clock, ctx: AuthContext, input: CreateWorkOrderInput): Record<string, unknown> {
  const now = clock.now();
  const id = newId('wo');
  const { siteId, regionId } = resolveLocation(db, ctx.orgId, input);

  if (input.assigneeId) {
    const m = db.get(
      "SELECT 1 AS x FROM memberships WHERE user_id = ? AND org_id = ? AND role IN ('engineer','dispatcher','ops_manager','admin')",
      input.assigneeId, ctx.orgId);
    if (!m) throw badRequest('Assignee must be an active member of your organization');
  }
  if (input.checklist && input.checklist.length > 50) throw badRequest('Checklist too long (max 50 items)');

  db.tx(() => {
    const seq = db.nextSequence(ctx.orgId, 'work_order');
    const number = `WO-${String(seq).padStart(4, '0')}`;
    const status = input.assigneeId ? 'assigned' : 'draft';
    db.run(
      `INSERT INTO work_orders (id, org_id, number, incident_id, asset_id, site_id, region_id, title, description,
                                status, priority, assignee_id, requested_by_id, scheduled_start, scheduled_end, due_at,
                                created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, ctx.orgId, number, input.incidentId ?? null, input.assetId ?? null, siteId, regionId,
      input.title.trim(), input.description ?? '', status, input.priority,
      input.assigneeId ?? null, ctx.userId, input.scheduledStart ?? null, input.scheduledEnd ?? null,
      input.dueAt ?? null, now, now);

    db.run(
      `INSERT INTO work_order_status_history (id, org_id, work_order_id, from_status, to_status, actor_id, note, at)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`,
      newId('wsh'), ctx.orgId, id, status, ctx.userId, 'created', now);

    (input.checklist ?? []).forEach((label, i) => {
      db.run(
        `INSERT INTO work_order_checklist (id, org_id, work_order_id, position, label, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        newId('wcl'), ctx.orgId, id, i, label.trim(), now);
    });

    if (input.requiredSkills?.length) {
      setRequiredSkills(db, ctx.orgId, id, input.requiredSkills);
    }

    if (input.incidentId) {
      addIncidentEvent(db, clock, ctx.orgId, input.incidentId, 'workorder_created', ctx.userId, {
        work_order_id: id, title: input.title, priority: input.priority,
      });
    }
  });

  const created = db.get('SELECT * FROM work_orders WHERE id = ?', id);
  return created ? woDto(db, created) : {};
}

export function woDto(db: Db, row: Record<string, unknown>): Record<string, unknown> {
  const id = String(row.id);
  const checklist = db.all(
    `SELECT c.*, u.name AS done_by_name FROM work_order_checklist c
       LEFT JOIN users u ON u.id = c.done_by_id
      WHERE c.work_order_id = ? ORDER BY c.position`, id);
  const assignee = row.assignee_id
    ? db.get('SELECT id, name, email FROM users WHERE id = ?', row.assignee_id)
    : null;
  const incident = row.incident_id
    ? db.get('SELECT id, number, title, severity, status FROM incidents WHERE id = ?', row.incident_id)
    : null;
  const asset = row.asset_id
    ? db.get('SELECT id, name, category FROM assets WHERE id = ?', row.asset_id)
    : null;
  const reservations = db.all(
    `SELECT r.*, p.sku, p.name AS product_name, w.name AS warehouse_name
       FROM inventory_reservations r
       JOIN products p ON p.id = r.product_id
       JOIN warehouses w ON w.id = r.warehouse_id
      WHERE r.work_order_id = ? ORDER BY r.created_at`, id);
  const history = db.all(
    `SELECT h.*, u.name AS actor_name FROM work_order_status_history h
       LEFT JOIN users u ON u.id = h.actor_id
      WHERE h.work_order_id = ? ORDER BY h.at ASC`, id);
  const evidence = db.all(
    'SELECT * FROM work_order_evidence WHERE work_order_id = ? ORDER BY created_at', id);
  const requiredSkills = db.all(
    `SELECT s.name FROM work_order_required_skills wr JOIN skills s ON s.id = wr.skill_id WHERE wr.work_order_id = ?`,
    id).map((r) => String(r.name));
  return {
    ...row,
    checklist,
    assignee,
    incident,
    asset,
    reservations,
    status_history: history,
    evidence,
    required_skills: requiredSkills,
  };
}

/** Attach required skills (by name) to a work order; unknown skill → 400. */
export function setRequiredSkills(db: Db, orgId: string, workOrderId: string, skills: string[]): void {
  db.run('DELETE FROM work_order_required_skills WHERE work_order_id = ? AND org_id = ?', workOrderId, orgId);
  for (const name of skills) {
    const skill = db.get('SELECT id FROM skills WHERE org_id = ? AND name = ?', orgId, name.trim());
    if (!skill) throw badRequest(`Unknown skill: ${name}`);
    db.run(
      'INSERT INTO work_order_required_skills (org_id, work_order_id, skill_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
      orgId, workOrderId, String(skill.id));
  }
}

export function assertWoOrg(db: Db, orgId: string, id: string): Record<string, unknown> {
  const row = db.get('SELECT * FROM work_orders WHERE id = ? AND org_id = ?', id, orgId);
  if (!row) throw notFound('Work order not found');
  return row;
}

export function bumpVersion(db: Db, row: Record<string, unknown>, expectedVersion: number, now: number): void {
  const res = db.run(
    'UPDATE work_orders SET version = version + 1, updated_at = ? WHERE id = ? AND version = ?',
    now, String(row.id), expectedVersion);
  if (Number(res.changes) !== 1) {
    throw conflict('Work order was modified concurrently (version mismatch)', 'version_conflict', {
      currentVersion: row.version,
    });
  }
}