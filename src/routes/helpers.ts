import type { FastifyRequest } from 'fastify';
import type { Deps } from '../http.ts';
import type { AuthContext } from '../sessions.ts';
import { publish } from '../realtime/bus.ts';
import { recordAudit } from '../audit.ts';
import { badRequest } from '../errors.ts';

export function publishChange(deps: Deps, ctx: AuthContext, type: string, data: unknown): void {
  publish(ctx.orgId, type, data, deps.clock.now());
}

export function audit(deps: Deps, ctx: AuthContext, input: {
  action: string;
  resourceType: string;
  resourceId: string;
  before?: unknown;
  after?: unknown;
}): void {
  recordAudit(deps.db, {
    orgId: ctx.orgId,
    actorId: ctx.userId,
    actorLabel: ctx.userEmail,
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    before: input.before,
    after: input.after,
    requestId: ctx.requestId,
    ip: ctx.ip,
    createdAt: deps.clock.now(),
  });
}

export function idempotencyKey(req: FastifyRequest): string | undefined {
  const h = req.headers['idempotency-key'];
  const v = Array.isArray(h) ? h[0] : h;
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length === 0) throw badRequest('Idempotency-Key header must be a non-empty string');
  return v;
}

/** Numeric coercion for query params with bounds. */
export function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

export function boolParam(v: unknown): boolean | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return undefined;
}

/** Health score for an asset: base by status, penalized by open incidents. */
export function computeHealth(status: string, openIncidents: { severity: string }[]): number {
  const base: Record<string, number> = {
    operational: 100,
    maintenance: 75,
    degraded: 55,
    down: 15,
    decommissioned: 0,
  };
  let score = base[status] ?? 50;
  const penalty: Record<string, number> = { sev1: 25, sev2: 15, sev3: 8, sev4: 3 };
  let total = 0;
  for (const inc of openIncidents) total += penalty[inc.severity] ?? 5;
  score -= Math.min(total, 60);
  return Math.max(0, Math.min(100, score));
}