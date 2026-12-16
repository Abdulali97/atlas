import type { Db } from './db.ts';
import { redact } from './security.ts';

export interface AuditInput {
  orgId: string;
  actorId: string | null;
  actorLabel?: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  before?: unknown;
  after?: unknown;
  requestId?: string | null;
  ip?: string | null;
  createdAt: number;
}

/**
 * Record an audit event. Values are redacted recursively (no passwords, tokens,
 * or secrets are ever persisted). `db` must be the same connection as the
 * surrounding transaction when called inside one, so audit rows commit/roll
 * back atomically with the change they describe.
 */
export function recordAudit(db: Db, input: AuditInput): void {
  db.run(
    `INSERT INTO audit_events
       (org_id, actor_id, actor_label, action, resource_type, resource_id,
        before, after, request_id, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.orgId,
    input.actorId,
    input.actorLabel ?? null,
    input.action,
    input.resourceType,
    input.resourceId,
    input.before === undefined ? null : JSON.stringify(redact(input.before)),
    input.after === undefined ? null : JSON.stringify(redact(input.after)),
    input.requestId ?? null,
    input.ip ?? null,
    input.createdAt,
  );
}

export interface AuditQuery {
  orgId: string;
  actorId?: string;
  action?: string;
  resourceType?: string;
  resourceId?: string;
  from?: number;
  to?: number;
  limit: number;
  offset: number;
}

export function queryAudit(db: Db, q: AuditQuery): { rows: Record<string, unknown>[]; total: number } {
  const where: string[] = ['org_id = ?'];
  const params: unknown[] = [q.orgId];
  if (q.actorId) { where.push('actor_id = ?'); params.push(q.actorId); }
  if (q.action) { where.push('action = ?'); params.push(q.action); }
  if (q.resourceType) { where.push('resource_type = ?'); params.push(q.resourceType); }
  if (q.resourceId) { where.push('resource_id = ?'); params.push(q.resourceId); }
  if (q.from !== undefined) { where.push('created_at >= ?'); params.push(q.from); }
  if (q.to !== undefined) { where.push('created_at <= ?'); params.push(q.to); }
  const clause = where.join(' AND ');
  const total = Number(db.get(`SELECT COUNT(*) AS c FROM audit_events WHERE ${clause}`, ...params)?.c ?? 0);
  const rows = db.all(
    `SELECT id, org_id, actor_id, actor_label, action, resource_type, resource_id,
            before, after, request_id, created_at
       FROM audit_events WHERE ${clause}
      ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    ...params,
    q.limit,
    q.offset,
  );
  return { rows, total };
}

export function distinctAuditActions(db: Db, orgId: string): string[] {
  return db
    .all('SELECT DISTINCT action FROM audit_events WHERE org_id = ? ORDER BY action', orgId)
    .map((r) => String(r.action));
}