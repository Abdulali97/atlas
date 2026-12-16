import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../http.ts';
import { requirePerm } from '../http.ts';
import { parse } from '../validate.ts';
import * as metrics from '../services/analytics.ts';
import { toCsv } from './audit.ts';

const DAY = 24 * 60 * 60 * 1000;

function rangeFromQuery(q: { from?: number; to?: number }, now: number) {
  return { from: q.from ?? now - 30 * DAY, to: q.to ?? now };
}

export function analyticsRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, clock } = deps;

  app.get('/api/analytics/overview', async (req) => {
    const ctx = requirePerm(req, deps, 'analytics:read');
    const q = parse(z.object({
      from: z.coerce.number().int().optional(),
      to: z.coerce.number().int().optional(),
    }), req.query);
    const now = clock.now();
    const range = rangeFromQuery(q, now);
    return metrics.overview(db, ctx.orgId, range, now);
  });

  app.get('/api/analytics/export.csv', async (req, reply) => {
    const ctx = requirePerm(req, deps, 'analytics:read');
    const q = parse(z.object({
      metric: z.enum(['open_incidents','mta','mttr','sla','backlog','engineers','inventory','assets','trend']),
      from: z.coerce.number().int().optional(),
      to: z.coerce.number().int().optional(),
    }), req.query);
    const now = clock.now();
    const range = rangeFromQuery(q, now);

    let columns: string[] = [];
    let rows: Record<string, unknown>[] = [];

    switch (q.metric) {
      case 'open_incidents': {
        columns = ['severity', 'count'];
        rows = metrics.openIncidentsBySeverity(db, ctx.orgId) as Record<string, unknown>[];
        break;
      }
      case 'mta': {
        columns = ['count', 'avg_minutes'];
        const m = metrics.meanTimeToAcknowledge(db, ctx.orgId, range);
        rows = [{ count: m.count, avg_minutes: m.avgMinutes }];
        break;
      }
      case 'mttr': {
        columns = ['count', 'avg_minutes'];
        const m = metrics.meanTimeToResolve(db, ctx.orgId, range);
        rows = [{ count: m.count, avg_minutes: m.avgMinutes }];
        break;
      }
      case 'sla': {
        const s = metrics.slaCompliance(db, ctx.orgId, range);
        columns = ['total', 'ack_met', 'ack_breached', 'ack_pending', 'resolve_met', 'resolve_breached', 'resolve_pending', 'ack_compliance_pct', 'resolve_compliance_pct'];
        rows = [s as unknown as Record<string, unknown>];
        break;
      }
      case 'backlog': {
        const b = metrics.workOrderBacklog(db, ctx.orgId, now);
        columns = ['status', 'count'];
        rows = b.by_status as Record<string, unknown>[];
        rows.push({ status: 'OVERDUE', count: b.overdue });
        break;
      }
      case 'engineers': {
        columns = ['user_id', 'name', 'active', 'completed_in_range', 'avg_hours_to_complete'];
        rows = metrics.engineerUtilization(db, ctx.orgId, range) as unknown as Record<string, unknown>[];
        break;
      }
      case 'inventory': {
        columns = ['sku', 'product_name', 'unit', 'consumed_qty'];
        rows = metrics.inventoryConsumption(db, ctx.orgId, range).by_product as Record<string, unknown>[];
        break;
      }
      case 'assets': {
        columns = ['status', 'count'];
        rows = metrics.assetAvailability(db, ctx.orgId).by_status as Record<string, unknown>[];
        break;
      }
      case 'trend': {
        columns = ['day', 'created', 'resolved'];
        rows = metrics.incidentTrend(db, ctx.orgId, 30, now) as unknown as Record<string, unknown>[];
        break;
      }
    }

    const csv = toCsv(rows, columns);
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="atlas-${q.metric}.csv"`);
    return reply.send(csv);
  });
}