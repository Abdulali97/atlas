import type { Db } from '../db.ts';
import type { Clock } from '../clock.ts';
import { notFound } from '../errors.ts';
import { newId } from '../ids.ts';
import { slaView, type SlaView } from './sla.ts';

export function getIncidentOrFail(db: Db, orgId: string, id: string): Record<string, unknown> {
  const row = db.get(
    `SELECT i.*, u.name AS owner_name, r.name AS reporter_name,
            a.name AS asset_name, s.name AS site_name, rg.name AS region_name
       FROM incidents i
       LEFT JOIN users u ON u.id = i.owner_id
       LEFT JOIN users r ON r.id = i.reporter_id
       LEFT JOIN assets a ON a.id = i.asset_id
       LEFT JOIN sites s ON s.id = i.site_id
       LEFT JOIN regions rg ON rg.id = i.region_id
      WHERE i.id = ? AND i.org_id = ?`,
    id, orgId);
  if (!row) throw notFound('Incident not found');
  return row;
}

export function incidentDto(db: Db, clock: Clock, row: Record<string, unknown>): Record<string, unknown> {
  const sla: SlaView | null = slaView(db, String(row.id), clock.now());
  const assets = db.all(
    `SELECT ia.asset_id, a.name, a.category, a.criticality, a.status
       FROM incident_assets ia JOIN assets a ON a.id = ia.asset_id
      WHERE ia.incident_id = ?`, row.id);
  const woCount = Number(db.get(
    'SELECT COUNT(*) AS c FROM work_orders WHERE org_id = ? AND incident_id = ?', row.org_id, row.id)?.c ?? 0);
  return { ...row, sla, affected_assets: assets, work_order_count: woCount };
}

export function addIncidentEvent(db: Db, clock: Clock, orgId: string, incidentId: string, type: string, actorId: string | null, payload: unknown): string {
  const id = newId('iev');
  db.run(
    `INSERT INTO incident_events (id, org_id, incident_id, type, actor_id, payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id, orgId, incidentId, type, actorId, JSON.stringify(payload ?? {}), clock.now());
  return id;
}

export function incidentTimeline(db: Db, incidentId: string): Record<string, unknown>[] {
  return db.all(
    `SELECT e.id, e.type, e.payload, e.created_at, e.actor_id, u.name AS actor_name
       FROM incident_events e LEFT JOIN users u ON u.id = e.actor_id
      WHERE e.incident_id = ? ORDER BY e.created_at ASC, e.id ASC`,
    incidentId,
  ).map((r) => ({ ...r, payload: r.payload ? JSON.parse(String(r.payload)) : {} }));
}