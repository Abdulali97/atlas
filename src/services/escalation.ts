import type { Db } from '../db.ts';
import type { Clock } from '../clock.ts';
import { newId } from '../ids.ts';
import { addIncidentEvent } from './incidents-common.ts';
import { policyFor } from './sla.ts';

/**
 * Apply an escalation level to an incident (idempotent: re-applying the same
 * level is a no-op). Used by both the manual route and the SLA job.
 * Levels: 0 = none, 1 = ack at risk/breached, 2 = resolve breached,
 * 3 = resolve far past due (beyond one escalation window).
 */
export function applyEscalation(
  db: Db,
  clock: Clock,
  orgId: string,
  incidentId: string,
  level: number,
  reason: string,
  actorId: string | null,
): boolean {
  const incident = db.get('SELECT id, status, escalation_level, escalated, severity FROM incidents WHERE id = ? AND org_id = ?', incidentId, orgId);
  if (!incident) return false;
  const prev = Number(incident.escalation_level);
  if (prev === level) return false; // idempotent: same level is a no-op
  const now = clock.now();
  db.run(
    'UPDATE incidents SET escalation_level = ?, escalated = ?, updated_at = ? WHERE id = ?',
    level, level > 0 ? 1 : 0, now, incidentId,
  );
  db.run(
    'UPDATE incident_sla SET escalation_level = ?, updated_at = ? WHERE incident_id = ?',
    level, now, incidentId,
  );
  addIncidentEvent(db, clock, orgId, incidentId, level > prev ? 'escalated' : 'deescalated', actorId, {
    from_level: prev,
    to_level: level,
    reason,
    automatic: actorId === null,
  });
  if (level > 0) {
    db.run(
      `INSERT INTO alerts (id, org_id, kind, message, resource_type, resource_id, created_at)
       VALUES (?, ?, 'escalation', ?, 'incident', ?, ?)`,
      newId('alr'), orgId,
      `Incident ${incidentId} escalated to level ${level}: ${reason}`,
      incidentId, now,
    );
  }
  return true;
}

export function escalationWindowFor(db: Db, orgId: string, severity: string): number {
  return policyFor(db, orgId, severity).policy.escalationMinutes * 60_000;
}