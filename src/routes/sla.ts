import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../http.ts';
import { requirePerm } from '../http.ts';
import { parse, uuidish, pagination } from '../validate.ts';
import { notFound } from '../errors.ts';
import { slaView } from '../services/sla.ts';
import { evaluateBreaches, effectiveNow, type SlaState } from '../sla/engine.ts';

export function slaRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, clock } = deps;

  // SLA board: incidents with SLA tracking, filterable, sorted by urgency.
  app.get('/api/sla/board', async (req) => {
    const ctx = requirePerm(req, deps, 'sla:read');
    const q = parse(z.object({
      state: z.enum(['pending','at_risk','breached','paused','met']).optional(),
      severity: z.enum(['sev1','sev2','sev3','sev4']).optional(),
      openOnly: z.enum(['true','false']).default('true'),
      ...pagination,
    }), req.query);

    const rows = db.all(
      `SELECT i.id, i.number, i.title, i.severity, i.status, i.created_at, i.escalation_level,
              s.ack_due_at, s.resolve_due_at, s.ack_state, s.resolve_state, s.paused_at, s.paused_accum_ms,
              s.ack_at, s.resolved_at
         FROM incident_sla s
         JOIN incidents i ON i.id = s.incident_id
        WHERE s.org_id = ?`, ctx.orgId);

    const now = clock.now();
    let enriched = rows.map((r) => {
      const state: SlaState = {
        ackDueAt: Number(r.ack_due_at),
        resolveDueAt: Number(r.resolve_due_at),
        ackState: r.ack_state as SlaState['ackState'],
        resolveState: r.resolve_state as SlaState['resolveState'],
        pausedAccumMs: Number(r.paused_accum_ms),
        pausedAt: r.paused_at === null ? null : Number(r.paused_at),
        ackAt: r.ack_at === null ? null : Number(r.ack_at),
        resolvedAt: r.resolved_at === null ? null : Number(r.resolved_at),
      };
      const ev = evaluateBreaches(state, now);
      const eNow = effectiveNow(state, now);
      let bucket: string;
      if (state.pausedAt !== null) bucket = 'paused';
      else if (ev.ackBreached || ev.resolveBreached) bucket = 'breached';
      else if (ev.resolveRemainingMs < 60 * 60_000 || ev.ackRemainingMs < 15 * 60_000) bucket = 'at_risk';
      else if (state.resolveState === 'met') bucket = 'met';
      else bucket = 'pending';
      return {
        incident_id: r.id, number: r.number, title: r.title, severity: r.severity, status: r.status,
        created_at: Number(r.created_at), escalation_level: Number(r.escalation_level),
        ack_due_at: state.ackDueAt, resolve_due_at: state.resolveDueAt,
        ack_state: state.ackState, resolve_state: state.resolveState,
        paused_at: state.pausedAt, ack_at: state.ackAt, resolved_at: state.resolvedAt,
        ack_remaining_ms: ev.ackRemainingMs, resolve_remaining_ms: ev.resolveRemainingMs,
        paused_accum_ms: state.pausedAccumMs,
        effective_paused: state.pausedAt !== null,
        bucket,
        sla: slaView(db, String(r.id), now),
      };
    });

    if (q.openOnly === 'true') {
      enriched = enriched.filter((e) => !['resolved','closed'].includes(String(e.status)));
    }
    if (q.state) enriched = enriched.filter((e) => e.bucket === q.state);
    if (q.severity) enriched = enriched.filter((e) => e.severity === q.severity);

    enriched.sort((a, b) => a.resolve_remaining_ms - b.resolve_remaining_ms);
    const total = enriched.length;
    const paged = enriched.slice(q.offset, q.offset + q.limit);

    const stats = {
      breached: enriched.filter((e) => e.bucket === 'breached').length,
      at_risk: enriched.filter((e) => e.bucket === 'at_risk').length,
      paused: enriched.filter((e) => e.bucket === 'paused').length,
      pending: enriched.filter((e) => e.bucket === 'pending').length,
      met: enriched.filter((e) => e.bucket === 'met').length,
    };
    return { rows: paged, total, limit: q.limit, offset: q.offset, stats };
  });

  // Single-incident SLA detail.
  app.get('/api/sla/incidents/:id', async (req) => {
    const ctx = requirePerm(req, deps, 'sla:read');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const inc = db.get('SELECT id, number, severity, status, created_at FROM incidents WHERE id = ? AND org_id = ?', id, ctx.orgId);
    if (!inc) throw notFound('Incident not found');
    const view = slaView(db, id, clock.now());
    return { incident: inc, sla: view };
  });
}