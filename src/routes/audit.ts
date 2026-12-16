import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../http.ts';
import { requirePerm } from '../http.ts';
import { parse, pagination } from '../validate.ts';
import { queryAudit, distinctAuditActions } from '../audit.ts';

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(rows: Record<string, unknown>[], columns: string[]): string {
  const header = columns.join(',');
  const body = rows.map((r) => columns.map((c) => csvCell(r[c])).join(',')).join('\n');
  return `${header}\n${body}\n`;
}

export function auditRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, clock } = deps;

  app.get('/api/audit', async (req) => {
    const ctx = requirePerm(req, deps, 'audit:read');
    const q = parse(z.object({
      actorId: z.string().max(64).optional(),
      action: z.string().max(100).optional(),
      resourceType: z.string().max(60).optional(),
      resourceId: z.string().max(64).optional(),
      from: z.coerce.number().int().optional(),
      to: z.coerce.number().int().optional(),
      ...pagination,
    }), req.query);
    const { rows, total } = queryAudit(db, {
      orgId: ctx.orgId,
      actorId: q.actorId,
      action: q.action,
      resourceType: q.resourceType,
      resourceId: q.resourceId,
      from: q.from,
      to: q.to,
      limit: q.limit,
      offset: q.offset,
    });
    const parsed = rows.map((r) => ({
      ...r,
      before: r.before ? JSON.parse(String(r.before)) : null,
      after: r.after ? JSON.parse(String(r.after)) : null,
    }));
    return { rows: parsed, total, limit: q.limit, offset: q.offset };
  });

  app.get('/api/audit/actions', async (req) => {
    const ctx = requirePerm(req, deps, 'audit:read');
    return { actions: distinctAuditActions(db, ctx.orgId) };
  });

  app.get('/api/audit/export.csv', async (req, reply) => {
    const ctx = requirePerm(req, deps, 'audit:read');
    const q = parse(z.object({
      action: z.string().max(100).optional(),
      resourceType: z.string().max(60).optional(),
      from: z.coerce.number().int().optional(),
      to: z.coerce.number().int().optional(),
    }), req.query);
    const { rows } = queryAudit(db, {
      orgId: ctx.orgId, action: q.action, resourceType: q.resourceType,
      from: q.from, to: q.to, limit: 10_000, offset: 0,
    });
    const csv = toCsv(
      rows.map((r) => ({
        ...r,
        before: r.before ? JSON.stringify(r.before) : '',
        after: r.after ? JSON.stringify(r.after) : '',
        created_iso: new Date(Number(r.created_at)).toISOString(),
      })),
      ['id', 'created_iso', 'actor_label', 'action', 'resource_type', 'resource_id', 'before', 'after', 'request_id'],
    );
    void clock;
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="atlas-audit-${ctx.orgId}.csv"`);
    return reply.send(csv);
  });
}