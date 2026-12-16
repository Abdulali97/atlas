import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../http.ts';
import { requireWrite } from '../http.ts';
import { parse, uuidish } from '../validate.ts';
import { badRequest, forbidden, conflict } from '../errors.ts';
import { recordAudit } from '../audit.ts';
import { publishChange } from './helpers.ts';
import { getIncidentOrFail, incidentDto, addIncidentEvent } from '../services/incidents-common.ts';
import { assertIncidentTransition, isReopen, assetStatusForIncident, type IncidentStatus, type Severity } from '../state/incident.ts';
import { applyStatusToSla, effectiveNow, type SlaState } from '../sla/engine.ts';
import { policyFor, policyShapeFromRow } from '../services/sla.ts';
import { applyEscalation } from '../services/escalation.ts';
import { createWorkOrder } from '../services/workorders.ts';
import type { Permission } from '../rbac.ts';

const transitionSchema = z.object({
  to: z.enum(['open','acknowledged','investigating','mitigated','resolved','closed']),
  note: z.string().max(4000).optional(),
  resolutionSummary: z.string().max(10_000).optional(),
}).strict();

const escalateSchema = z.object({
  level: z.number().int().min(0).max(3),
  reason: z.string().min(3).max(1000),
}).strict();

const woFromIncidentSchema = z.object({
  title: z.string().min(3).max(300),
  description: z.string().max(10_000).optional(),
  priority: z.enum(['low','medium','high','urgent']).default('medium'),
  assetId: uuidish.nullish(),
  dueAt: z.number().int().positive().nullish(),
  checklist: z.array(z.string().min(1).max(300)).max(50).optional(),
  requiredSkills: z.array(z.string().min(1).max(60)).max(10).optional(),
  assigneeId: uuidish.nullish(),
}).strict();

/** Permission required to move an incident INTO a given status. */
function permForTarget(to: IncidentStatus): Permission {
  switch (to) {
    case 'resolved':
    case 'closed':
    case 'open': // reopen
      return 'incidents:resolve';
    default:
      return 'incidents:triage';
  }
}

export function incidentActionRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, clock } = deps;

  app.post('/api/incidents/:id/transitions', async (req) => {
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(transitionSchema, req.body);

    // Permission is evaluated against the target status.
    const ctx = requireWrite(req, deps, permForTarget(body.to));

    const before = getIncidentOrFail(db, ctx.orgId, id);
    const from = String(before.status) as IncidentStatus;
    assertIncidentTransition(from, body.to);

    const reopening = isReopen(from, body.to);
    if (reopening && !body.note?.trim()) {
      throw badRequest('Reopening an incident requires a justification note', 'reopen_justification_required');
    }
    if (body.to === 'resolved' && !body.resolutionSummary?.trim() && !String(before.resolution_summary ?? '').trim()) {
      throw badRequest('Resolving an incident requires a resolution summary', 'resolution_summary_required');
    }

    const now = clock.now();
    const slaRow = db.get('SELECT * FROM incident_sla WHERE incident_id = ?', id);
    const policyRow = slaRow
      ? db.get('SELECT * FROM sla_policies WHERE id = ?', slaRow.policy_id)
      : null;
    const policy = policyRow ? policyShapeFromRow(policyRow) : policyFor(db, ctx.orgId, String(before.severity)).policy;

    let slaState: SlaState | null = null;
    if (slaRow) {
      slaState = {
        ackDueAt: Number(slaRow.ack_due_at),
        resolveDueAt: Number(slaRow.resolve_due_at),
        ackState: slaRow.ack_state as SlaState['ackState'],
        resolveState: slaRow.resolve_state as SlaState['resolveState'],
        pausedAccumMs: Number(slaRow.paused_accum_ms),
        pausedAt: slaRow.paused_at === null ? null : Number(slaRow.paused_at),
        ackAt: slaRow.ack_at === null ? null : Number(slaRow.ack_at),
        resolvedAt: slaRow.resolved_at === null ? null : Number(slaRow.resolved_at),
      };
    }

    db.tx(() => {
      const sets = ['status = ?', 'version = version + 1', 'updated_at = ?'];
      const params: unknown[] = [body.to, now];
      if (body.to === 'acknowledged' && !before.acknowledged_at) { sets.push('acknowledged_at = ?'); params.push(now); }
      if (body.to === 'resolved') { sets.push('resolved_at = ?'); params.push(now); }
      // Closing releases the dedupe claim so the fingerprint can be re-attracted later.
      if (body.to === 'closed') { sets.push('closed_at = ?', 'dedupe_key = NULL'); params.push(now); }
      if (reopening) {
        sets.push('resolved_at = NULL', 'closed_at = NULL', 'resolution_summary = NULL', 'dedupe_key = NULL');
      }
      if (body.to === 'resolved' && body.resolutionSummary) {
        sets.push('resolution_summary = ?'); params.push(body.resolutionSummary.trim());
      }
      const res = db.run(
        `UPDATE incidents SET ${sets.join(', ')} WHERE id = ? AND org_id = ? AND version = ?`,
        ...params, id, ctx.orgId, Number(before.version));
      if (Number(res.changes) !== 1) {
        throw conflict('Incident was modified concurrently (version mismatch)', 'version_conflict');
      }

      if (reopening) {
        addIncidentEvent(db, clock, ctx.orgId, id, 'reopened', ctx.userId, {
          from, note: body.note?.trim(), previous_resolution: before.resolution_summary,
        });
        // De-escalate on reopen: the incident is live again, level recomputed by SLA job.
        db.run('UPDATE incidents SET escalation_level = 0, escalated = 0 WHERE id = ?', id);
      }

      if (slaState) {
        slaState = applyStatusToSla(slaState, body.to, policy, now);
        const eNow = effectiveNow(slaState, now);
        if (body.to === 'acknowledged' && slaState.ackState === 'pending') {
          slaState = { ...slaState, ackAt: now, ackState: eNow > slaState.ackDueAt ? 'breached' : 'met' };
        }
        if (body.to === 'resolved') {
          slaState = { ...slaState, resolvedAt: now, resolveState: eNow > slaState.resolveDueAt ? 'breached' : 'met' };
        }
        const pausedAt = slaState.pausedAt;
        db.run(
          `UPDATE incident_sla SET ack_state = ?, resolve_state = ?, paused_at = ?, paused_accum_ms = ?,
                  ack_at = ?, resolved_at = ?, updated_at = ?
            WHERE incident_id = ?`,
          slaState.ackState, slaState.resolveState, pausedAt, slaState.pausedAccumMs,
          slaState.ackAt, slaState.resolvedAt, now, id,
        );
      }

      addIncidentEvent(db, clock, ctx.orgId, id, 'status_changed', ctx.userId, {
        from,
        to: body.to,
        note: body.note ?? null,
        resolution_summary: body.to === 'resolved' ? (body.resolutionSummary ?? before.resolution_summary) : undefined,
        sla_paused: slaState?.pausedAt !== null && slaState?.pausedAt !== undefined,
      });
      if (body.to === 'resolved') {
        addIncidentEvent(db, clock, ctx.orgId, id, 'resolved', ctx.userId, {
          summary: body.resolutionSummary ?? before.resolution_summary,
        });
      }
      if (body.to === 'closed') {
        addIncidentEvent(db, clock, ctx.orgId, id, 'closed', ctx.userId, { note: body.note ?? null });
      }

      // Asset status side-effects.
      const assetId = before.asset_id ? String(before.asset_id) : null;
      if (assetId) {
        const asset = db.get('SELECT status FROM assets WHERE id = ?', assetId);
        if (asset) {
          if (body.to === 'resolved') {
            const others = Number(db.get(
              `SELECT COUNT(*) AS c FROM incidents WHERE org_id = ? AND asset_id = ? AND status IN ('open','acknowledged','investigating','mitigated') AND id <> ?`,
              ctx.orgId, assetId, id)?.c ?? 0);
            const restored = assetStatusForIncident(String(asset.status), String(before.severity) as Severity, 'restore', others);
            if (restored) {
              db.run('UPDATE assets SET status = ?, updated_at = ? WHERE id = ?', restored, now, assetId);
              addIncidentEvent(db, clock, ctx.orgId, id, 'sla_note', null, {
                kind: 'asset_status_changed', asset_id: assetId, from: asset.status, to: restored, reason: 'incident resolved',
              });
            }
          }
        }
      }

      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: reopening ? 'incident.reopened' : body.to === 'resolved' ? 'incident.resolved' : 'incident.status_changed',
        resourceType: 'incident', resourceId: id,
        before: { status: from },
        after: { status: body.to, note: body.note ?? null, resolution_summary: body.resolutionSummary ?? null },
        requestId: ctx.requestId, ip: ctx.ip, createdAt: now,
      });
    });

    publishChange(deps, ctx, 'incident.updated', { id, status: body.to });
    return incidentDto(db, clock, getIncidentOrFail(db, ctx.orgId, id));
  });

  app.post('/api/incidents/:id/escalations', async (req) => {
    const ctx = requireWrite(req, deps, 'incidents:triage');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(escalateSchema, req.body);
    getIncidentOrFail(db, ctx.orgId, id);
    let changed = false;
    db.tx(() => {
      changed = applyEscalation(db, clock, ctx.orgId, id, body.level, body.reason.trim(), ctx.userId);
      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: body.level > 0 ? 'incident.escalated' : 'incident.deescalated',
        resourceType: 'incident', resourceId: id,
        after: { level: body.level, reason: body.reason },
        requestId: ctx.requestId, ip: ctx.ip, createdAt: clock.now(),
      });
    });
    if (!changed) throw conflict('Incident is already at escalation level ' + body.level, 'no_change');
    publishChange(deps, ctx, 'incident.updated', { id });
    return { ok: true, changed };
  });

  app.post('/api/incidents/:id/work-orders', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'workorders:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(woFromIncidentSchema, req.body);
    const incident = getIncidentOrFail(db, ctx.orgId, id);
    if (String(incident.status) === 'closed') {
      throw forbidden('Cannot create work orders for a closed incident');
    }
    const assetId = body.assetId ?? (incident.asset_id ? String(incident.asset_id) : null);
    const wo = createWorkOrder(db, clock, ctx, {
      title: body.title,
      description: body.description,
      priority: body.priority ?? 'medium',
      incidentId: id,
      assetId,
      dueAt: body.dueAt ?? null,
      assigneeId: body.assigneeId ?? null,
      checklist: body.checklist,
      requiredSkills: body.requiredSkills,
    });
    publishChange(deps, ctx, 'workorder.created', { id: wo.id, number: wo.number, incident_id: id });
    return reply.code(201).send(wo);
  });
}