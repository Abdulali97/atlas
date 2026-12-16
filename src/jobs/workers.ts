import type { JobHandler, JobExecContext } from './runner.ts';
import { evaluateBreaches, escalationLevel, type SlaState } from '../sla/engine.ts';
import { policyFor } from '../services/sla.ts';
import { applyEscalation } from '../services/escalation.ts';
import * as inv from '../services/inventory.ts';
import { purgeExpiredSessions } from '../sessions.ts';
import { publish } from '../realtime/bus.ts';
import { newId } from '../ids.ts';

/**
 * Durable background job handlers. All are idempotent: re-running with the
 * same data is a no-op (state-guarded UPDATEs, dedupe keys, bucketed keys).
 */

function toSlaState(row: Record<string, unknown>): SlaState {
  return {
    ackDueAt: Number(row.ack_due_at),
    resolveDueAt: Number(row.resolve_due_at),
    ackState: row.ack_state as SlaState['ackState'],
    resolveState: row.resolve_state as SlaState['resolveState'],
    pausedAccumMs: Number(row.paused_accum_ms),
    pausedAt: row.paused_at === null ? null : Number(row.paused_at),
    ackAt: row.ack_at === null ? null : Number(row.ack_at),
    resolvedAt: row.resolved_at === null ? null : Number(row.resolved_at),
  };
}

/**
 * Scan open incidents for SLA breaches and escalation levels.
 * Runs org-wide (orgId null) or for one org.
 */
function slaScan(ctx: JobExecContext, orgFilter?: string): number {
  const { db, clock } = ctx;
  const where = ["i.status NOT IN ('closed')"];
  const params: unknown[] = [];
  if (orgFilter) { where.push('i.org_id = ?'); params.push(orgFilter); }
  const incidents = db.all(
    `SELECT i.id, i.org_id, i.severity, i.status, i.escalation_level,
            s.ack_due_at, s.resolve_due_at, s.ack_state, s.resolve_state,
            s.paused_at, s.paused_accum_ms, s.ack_at, s.resolved_at
       FROM incident_sla s
       JOIN incidents i ON i.id = s.incident_id
      WHERE ${where.join(' AND ')}`,
    ...params);

  const now = clock.now();
  let updated = 0;
  for (const row of incidents) {
    const orgId = String(row.org_id);
    const state = toSlaState(row);
    const ev = evaluateBreaches(state, now);
    const { policy } = policyFor(db, orgId, String(row.severity));

    const sets: string[] = [];
    const setsParams: unknown[] = [];
    if (ev.ackBreached && state.ackState === 'pending') {
      sets.push("ack_state = 'breached'", 'ack_breached_at = ?');
      setsParams.push(now);
    }
    if (ev.resolveBreached && (state.resolveState === 'pending')) {
      sets.push("resolve_state = 'breached'", 'resolve_breached_at = ?');
      setsParams.push(now);
    }
    if (sets.length) {
      db.run(`UPDATE incident_sla SET ${sets.join(', ')}, updated_at = ? WHERE incident_id = ?`,
        ...setsParams, now, String(row.id));
      updated++;
    }

    // Recompute escalation level (idempotent inside applyEscalation).
    const level = escalationLevel({ ...state, ackState: ev.ackBreached ? 'breached' : state.ackState, resolveState: ev.resolveBreached ? 'breached' : state.resolveState }, now, policy.escalationMinutes * 60_000);
    const current = Number(row.escalation_level);
    if (level !== current && String(row.status) !== 'resolved') {
      const reasons: Record<number, string> = {
        1: 'acknowledgment deadline at risk or breached',
        2: 'resolution deadline breached',
        3: 'resolution deadline breached and more than one escalation window past due',
      };
      db.tx(() => {
        applyEscalation(db, clock, orgId, String(row.id), level, reasons[level] ?? 'SLA policy', null);
      });
      updated++;
    }
  }
  return updated;
}

function lowStockScan(ctx: JobExecContext, orgFilter?: string): number {
  const { db, clock } = ctx;
  const orgs = orgFilter
    ? [{ id: orgFilter }]
    : db.all('SELECT id FROM organizations') as { id: string }[];
  let created = 0;
  const now = clock.now();
  for (const org of orgs) {
    const orgId = String(org.id);
    const low = inv.lowStockLevels(db, orgId);
    const lowKeys = new Set(low.map((l) => `${l.warehouse_id}:${l.product_id}`));
    for (const item of low) {
      const existing = db.get(
        `SELECT 1 AS x FROM inventory_alerts
          WHERE org_id = ? AND warehouse_id = ? AND product_id = ? AND kind = 'low_stock' AND resolved = 0`,
        orgId, item.warehouse_id, item.product_id);
      if (!existing) {
        db.run(
          `INSERT INTO inventory_alerts (id, org_id, warehouse_id, product_id, kind, message, created_at)
           VALUES (?, ?, ?, ?, 'low_stock', ?, ?)`,
          newId('alr'), orgId, item.warehouse_id, item.product_id,
          `Low stock: ${item.sku} ${item.product_name} at ${item.warehouse_name} — available ${item.available}, reorder point ${item.reorder_point}`,
          now);
        created++;
        publish(orgId, 'alert.created', {
          kind: 'low_stock', product_id: item.product_id, sku: item.sku,
          warehouse_id: item.warehouse_id, available: item.available,
        }, now);
      }
    }
    // Resolve alerts whose item is healthy again.
    const openAlerts = db.all(
      `SELECT id, warehouse_id, product_id FROM inventory_alerts WHERE org_id = ? AND resolved = 0 AND kind = 'low_stock'`,
      orgId);
    for (const a of openAlerts) {
      if (!lowKeys.has(`${a.warehouse_id}:${a.product_id}`)) {
        db.run('UPDATE inventory_alerts SET resolved = 1, resolved_at = ? WHERE id = ?', now, String(a.id));
      }
    }
  }
  return created;
}

export function registerJobHandlers(): Record<string, JobHandler> {
  return {
    sla_scan: async (ctx) => {
      slaScan(ctx, ctx.orgId ?? undefined);
    },
    low_stock_scan: async (ctx) => {
      lowStockScan(ctx, ctx.orgId ?? undefined);
    },
    session_purge: async (ctx) => {
      purgeExpiredSessions(ctx.db, ctx.clock);
    },
  };
}

export { slaScan, lowStockScan };