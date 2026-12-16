import type { Db } from '../db.ts';

/**
 * Operational analytics computed from live application data.
 * Every metric definition is documented here and in docs/analytics.md.
 */

export interface Range { from: number; to: number }

const DAY = 24 * 60 * 60 * 1000;

/** Open incidents by severity (status in open/acknowledged/investigating/mitigated). */
export function openIncidentsBySeverity(db: Db, orgId: string) {
  return db.all(
    `SELECT severity, COUNT(*) AS count FROM incidents
      WHERE org_id = ? AND status IN ('open','acknowledged','investigating','mitigated')
      GROUP BY severity ORDER BY severity`, orgId);
}

/**
 * Mean time to acknowledge: avg(acknowledged_at - created_at) over incidents
 * acknowledged within the range.
 */
export function meanTimeToAcknowledge(db: Db, orgId: string, range: Range): { count: number; avgMinutes: number | null } {
  const row = db.get(
    `SELECT COUNT(*) AS c, AVG(acknowledged_at - created_at) / 60000.0 AS avg_min
       FROM incidents
      WHERE org_id = ? AND acknowledged_at IS NOT NULL
        AND acknowledged_at >= ? AND acknowledged_at <= ?`,
    orgId, range.from, range.to);
  return { count: Number(row?.c ?? 0), avgMinutes: row?.avg_min === null || row?.avg_min === undefined ? null : Number(Number(row.avg_min).toFixed(1)) };
}

/**
 * Mean time to resolve: avg(resolved_at - created_at) over incidents resolved
 * within the range.
 */
export function meanTimeToResolve(db: Db, orgId: string, range: Range): { count: number; avgMinutes: number | null } {
  const row = db.get(
    `SELECT COUNT(*) AS c, AVG(resolved_at - created_at) / 60000.0 AS avg_min
       FROM incidents
      WHERE org_id = ? AND resolved_at IS NOT NULL
        AND resolved_at >= ? AND resolved_at <= ?`,
    orgId, range.from, range.to);
  return { count: Number(row?.c ?? 0), avgMinutes: row?.avg_min === null || row?.avg_min === undefined ? null : Number(Number(row.avg_min).toFixed(1)) };
}

/**
 * SLA compliance: over incidents with SLA rows touched in the range
 * (created within range), the share whose ack and resolve states are 'met'
 * vs 'breached'. Paused rows count against neither until evaluated.
 */
export function slaCompliance(db: Db, orgId: string, range: Range) {
  const r = db.get(
    `SELECT
       SUM(CASE WHEN s.ack_state = 'met' THEN 1 ELSE 0 END) AS ack_met,
       SUM(CASE WHEN s.ack_state = 'breached' THEN 1 ELSE 0 END) AS ack_breached,
       SUM(CASE WHEN s.ack_state = 'pending' THEN 1 ELSE 0 END) AS ack_pending,
       SUM(CASE WHEN s.resolve_state = 'met' THEN 1 ELSE 0 END) AS res_met,
       SUM(CASE WHEN s.resolve_state = 'breached' THEN 1 ELSE 0 END) AS res_breached,
       SUM(CASE WHEN s.resolve_state IN ('pending','paused') THEN 1 ELSE 0 END) AS res_pending,
       COUNT(*) AS total
     FROM incident_sla s
     JOIN incidents i ON i.id = s.incident_id
     WHERE s.org_id = ? AND i.created_at >= ? AND i.created_at <= ?`,
    orgId, range.from, range.to);
  const total = Number(r?.total ?? 0);
  const pct = (num: unknown) => (total === 0 ? null : Math.round((Number(num ?? 0) / total) * 1000) / 10);
  return {
    total,
    ack_met: Number(r?.ack_met ?? 0), ack_breached: Number(r?.ack_breached ?? 0), ack_pending: Number(r?.ack_pending ?? 0),
    resolve_met: Number(r?.res_met ?? 0), resolve_breached: Number(r?.res_breached ?? 0), resolve_pending: Number(r?.res_pending ?? 0),
    ack_compliance_pct: pct(r?.ack_met),
    resolve_compliance_pct: pct(r?.res_met),
  };
}

/** Work order backlog: counts by status, overdue count, avg age of active WOs. */
export function workOrderBacklog(db: Db, orgId: string, now: number) {
  const byStatus = db.all(
    'SELECT status, COUNT(*) AS count FROM work_orders WHERE org_id = ? GROUP BY status ORDER BY status', orgId);
  const overdue = Number(db.get(
    `SELECT COUNT(*) AS c FROM work_orders
      WHERE org_id = ? AND due_at IS NOT NULL AND due_at < ?
        AND status IN ('draft','assigned','scheduled','in_progress')`, orgId, now)?.c ?? 0);
  const activeAge = db.get(
    `SELECT AVG((? - created_at) / 86400000.0) AS avg_days FROM work_orders
      WHERE org_id = ? AND status IN ('assigned','scheduled','in_progress')`, now, orgId);
  return {
    by_status: byStatus,
    overdue,
    active_avg_age_days: activeAge?.avg_days === null || activeAge?.avg_days === undefined ? null : Number(Number(activeAge.avg_days).toFixed(1)),
  };
}

/**
 * Engineer utilization: per engineer — active WOs, completed-and-approved in
 * range, avg hours from start to completion, and load ratio.
 */
export function engineerUtilization(db: Db, orgId: string, range: Range) {
  const rows = db.all(
    `SELECT u.id, u.name,
       SUM(CASE WHEN w.status IN ('assigned','scheduled','in_progress') THEN 1 ELSE 0 END) AS active,
       SUM(CASE WHEN w.status = 'approved' AND w.decided_at >= ? AND w.decided_at <= ? THEN 1 ELSE 0 END) AS completed,
       AVG(CASE WHEN w.status = 'approved' AND w.started_at IS NOT NULL AND w.completed_at IS NOT NULL
                AND w.decided_at >= ? AND w.decided_at <= ?
           THEN (w.completed_at - w.started_at) / 3600000.0 END) AS avg_hours
      FROM users u
      JOIN memberships m ON m.user_id = u.id AND m.org_id = ?
      LEFT JOIN work_orders w ON w.assignee_id = u.id AND w.org_id = ?
     WHERE m.org_id = ? AND m.role = 'engineer' AND u.disabled = 0
     GROUP BY u.id, u.name ORDER BY u.name`,
    range.from, range.to, range.from, range.to, orgId, orgId, orgId);
  return rows.map((r) => ({
    user_id: r.id, name: r.name,
    active: Number(r.active ?? 0),
    completed_in_range: Number(r.completed ?? 0),
    avg_hours_to_complete: r.avg_hours === null || r.avg_hours === undefined ? null : Number(Number(r.avg_hours).toFixed(1)),
  }));
}

/** Inventory consumption: consumed qty per product in range + movement totals. */
export function inventoryConsumption(db: Db, orgId: string, range: Range) {
  const byProduct = db.all(
    `SELECT p.sku, p.name AS product_name, p.unit,
            SUM(-m.on_hand_delta) AS consumed_qty
       FROM inventory_movements m
       JOIN products p ON p.id = m.product_id
      WHERE m.org_id = ? AND m.kind = 'reserve_consume' AND m.created_at >= ? AND m.created_at <= ?
      GROUP BY p.id ORDER BY consumed_qty DESC LIMIT 20`,
    orgId, range.from, range.to);
  const movements = db.all(
    `SELECT kind, COUNT(*) AS count, COALESCE(SUM(on_hand_delta), 0) AS net_on_hand
       FROM inventory_movements WHERE org_id = ? AND created_at >= ? AND created_at <= ?
      GROUP BY kind ORDER BY kind`, orgId, range.from, range.to);
  return { by_product: byProduct, movements };
}

/**
 * Asset availability: share of assets operational (operational+degraded still
 * count as available? No — availability = operational / total non-decommissioned),
 * plus status breakdown and worst sites.
 */
export function assetAvailability(db: Db, orgId: string) {
  const total = Number(db.get(
    "SELECT COUNT(*) AS c FROM assets WHERE org_id = ? AND status <> 'decommissioned'", orgId)?.c ?? 0);
  const operational = Number(db.get(
    "SELECT COUNT(*) AS c FROM assets WHERE org_id = ? AND status = 'operational'", orgId)?.c ?? 0);
  const byStatus = db.all(
    'SELECT status, COUNT(*) AS count FROM assets WHERE org_id = ? GROUP BY status ORDER BY status', orgId);
  const byRegion = db.all(
    `SELECT r.name AS region,
            SUM(CASE WHEN a.status = 'operational' THEN 1 ELSE 0 END) AS operational,
            COUNT(*) AS total
       FROM assets a
       JOIN sites s ON s.id = a.site_id
       JOIN regions r ON r.id = s.region_id
      WHERE a.org_id = ? AND a.status <> 'decommissioned'
      GROUP BY r.id, r.name ORDER BY r.name`, orgId);
  return {
    total_active: total,
    operational,
    availability_pct: total === 0 ? null : Math.round((operational / total) * 1000) / 10,
    by_status: byStatus,
    by_region: byRegion,
  };
}

/** Daily created vs resolved incident counts for the last N days (chart). */
export function incidentTrend(db: Db, orgId: string, days = 30, now = Date.now()) {
  const from = now - days * DAY;
  const created = db.all(
    `SELECT created_at, COUNT(*) AS c FROM incidents WHERE org_id = ? AND created_at >= ? GROUP BY created_at / 86400000`,
    orgId, from);
  const resolved = db.all(
    `SELECT resolved_at, COUNT(*) AS c FROM incidents WHERE org_id = ? AND resolved_at IS NOT NULL AND resolved_at >= ? GROUP BY resolved_at / 86400000`,
    orgId, from);
  const buckets: { day: string; created: number; resolved: number }[] = [];
  const byDay = new Map<string, { created: number; resolved: number }>();
  for (let d = from; d <= now; d += DAY) {
    const key = new Date(d).toISOString().slice(0, 10);
    byDay.set(key, { created: 0, resolved: 0 });
  }
  for (const r of created) {
    const key = new Date(Number(r.created_at)).toISOString().slice(0, 10);
    const b = byDay.get(key);
    if (b) b.created += Number(r.c);
  }
  for (const r of resolved) {
    const key = new Date(Number(r.resolved_at)).toISOString().slice(0, 10);
    const b = byDay.get(key);
    if (b) b.resolved += Number(r.c);
  }
  for (const [day, v] of byDay) buckets.push({ day, created: v.created, resolved: v.resolved });
  return buckets;
}

export function overview(db: Db, orgId: string, range: Range, now: number) {
  return {
    open_incidents_by_severity: openIncidentsBySeverity(db, orgId),
    mta: meanTimeToAcknowledge(db, orgId, range),
    mttr: meanTimeToResolve(db, orgId, range),
    sla: slaCompliance(db, orgId, range),
    work_order_backlog: workOrderBacklog(db, orgId, now),
    engineer_utilization: engineerUtilization(db, orgId, range),
    inventory_consumption: inventoryConsumption(db, orgId, range),
    asset_availability: assetAvailability(db, orgId),
    incident_trend: incidentTrend(db, orgId, 30, now),
  };
}