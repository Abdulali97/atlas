import type { Db } from '../db.ts';
import type { Clock } from '../clock.ts';
import { evaluateBreaches, type PolicyShape, type SlaState } from '../sla/engine.ts';

export const DEFAULT_POLICIES: Record<string, PolicyShape> = {
  sev1: { ackMinutes: 15, resolveMinutes: 240, pauseAllowed: true, pauseOnStatus: 'mitigated', escalationMinutes: 60 },
  sev2: { ackMinutes: 30, resolveMinutes: 480, pauseAllowed: true, pauseOnStatus: 'mitigated', escalationMinutes: 120 },
  sev3: { ackMinutes: 120, resolveMinutes: 1440, pauseAllowed: true, pauseOnStatus: 'mitigated', escalationMinutes: 240 },
  sev4: { ackMinutes: 480, resolveMinutes: 4320, pauseAllowed: false, pauseOnStatus: 'mitigated', escalationMinutes: 720 },
};

export interface SlaPolicyRow {
  id: string;
  severity: string;
  ackMinutes: number;
  resolveMinutes: number;
  pauseAllowed: boolean;
  pauseOnStatus: string;
  escalationMinutes: number;
}

/** Org policy for a severity, falling back to documented defaults. */
export function policyFor(db: Db, orgId: string, severity: string): { policyId: string | null; policy: PolicyShape } {
  const row = db.get('SELECT * FROM sla_policies WHERE org_id = ? AND severity = ?', orgId, severity);
  if (row) {
    return {
      policyId: String(row.id),
      policy: {
        ackMinutes: Number(row.ack_minutes),
        resolveMinutes: Number(row.resolve_minutes),
        pauseAllowed: Number(row.pause_allowed) === 1,
        pauseOnStatus: String(row.pause_on_status),
        escalationMinutes: Number(row.escalation_minutes),
      },
    };
  }
  return { policyId: null, policy: DEFAULT_POLICIES[severity] ?? DEFAULT_POLICIES['sev3']! };
}

export function policyShapeFromRow(row: Record<string, unknown>): PolicyShape {
  return {
    ackMinutes: Number(row.ack_minutes),
    resolveMinutes: Number(row.resolve_minutes),
    pauseAllowed: Number(row.pause_allowed) === 1,
    pauseOnStatus: String(row.pause_on_status),
    escalationMinutes: Number(row.escalation_minutes),
  };
}

/** Ensure an incident has an SLA tracking row; creates it from creation time. */
export function ensureSlaRow(db: Db, clock: Clock, input: {
  incidentId: string;
  orgId: string;
  severity: string;
  createdAt: number;
}): void {
  const existing = db.get('SELECT 1 AS x FROM incident_sla WHERE incident_id = ?', input.incidentId);
  if (existing) return;
  const { policyId, policy } = policyFor(db, input.orgId, input.severity);
  const ackDue = input.createdAt + policy.ackMinutes * 60_000;
  const resolveDue = input.createdAt + policy.resolveMinutes * 60_000;
  const now = clock.now();
  db.run(
    `INSERT INTO incident_sla (incident_id, org_id, policy_id, ack_due_at, resolve_due_at,
                               ack_state, resolve_state, paused_accum_ms, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', 'pending', 0, ?)`,
    input.incidentId, input.orgId, policyId, ackDue, resolveDue, now,
  );
  // policyId is NULL when the built-in default policy applies.
  db.run('UPDATE incidents SET sla_policy_id = ? WHERE id = ?', policyId, input.incidentId);
}

export interface SlaView {
  incidentId: string;
  ackDueAt: number;
  resolveDueAt: number;
  ackState: string;
  resolveState: string;
  pausedAt: number | null;
  pausedAccumMs: number;
  ackAt: number | null;
  resolvedAt: number | null;
  escalationLevel: number;
  ackRemainingMs: number;
  resolveRemainingMs: number;
}

export function slaView(db: Db, incidentId: string, now: number): SlaView | null {
  const row = db.get('SELECT * FROM incident_sla WHERE incident_id = ?', incidentId);
  if (!row) return null;
  const state: SlaState = {
    ackDueAt: Number(row.ack_due_at),
    resolveDueAt: Number(row.resolve_due_at),
    ackState: row.ack_state as SlaState['ackState'],
    resolveState: row.resolve_state as SlaState['resolveState'],
    pausedAccumMs: Number(row.paused_accum_ms),
    pausedAt: row.paused_at === null ? null : Number(row.paused_at),
    ackAt: row.ack_at === null ? null : Number(row.ack_at),
    resolvedAt: row.resolved_at === null ? null : Number(row.resolved_at),
  };
  const ev = evaluateBreaches(state, now);
  return {
    incidentId,
    ackDueAt: state.ackDueAt,
    resolveDueAt: state.resolveDueAt,
    ackState: String(row.ack_state),
    resolveState: String(row.resolve_state),
    pausedAt: state.pausedAt,
    pausedAccumMs: state.pausedAccumMs,
    ackAt: state.ackAt,
    resolvedAt: state.resolvedAt,
    escalationLevel: Number(row.escalation_level),
    ackRemainingMs: ev.ackRemainingMs,
    resolveRemainingMs: ev.resolveRemainingMs,
  };
}