import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestEnv, api, type TestEnv, type Session, MINUTE, HOUR } from '../helpers.ts';

/**
 * Analytics + audit reporting: metrics computed from real flows with known
 * timings, SLA compliance, backlog, utilization, inventory consumption,
 * asset availability, CSV exports, and audit redaction guarantees.
 */
describe('analytics & reporting', () => {
  let env: TestEnv;
  let admin: Session;
  let engineer: Session;

  beforeEach(async () => {
    env = await createTestEnv();
    await env.createUser('boss@acme.test', 'AcmePass123', { orgName: 'Acme', orgSlug: 'acme' });
    admin = await env.login('boss@acme.test', 'AcmePass123');
    await env.createUser('eng@acme.test', 'EngPass1234', { orgId: admin.orgId, role: 'engineer', name: 'Eva Engineer' });
    engineer = await env.login('eng@acme.test', 'EngPass1234');
  });
  afterEach(() => env.close());

  const mkIncident = async (title: string, severity = 'sev3') =>
    ((await api(env, { method: 'POST', url: '/api/incidents', session: admin, body: { title, severity } })).body as { id: string }).id;
  const transition = (id: string, to: string, extra: Record<string, unknown> = {}) =>
    api(env, { method: 'POST', url: `/api/incidents/${id}/transitions`, session: admin, body: { to, ...extra } });
  /** Touch the API to slide the session's idle TTL across big clock jumps. */
  const ping = async () => {
    const res = await api(env, { method: 'GET', url: '/api/auth/me', session: admin });
    expect(res.status).toBe(200);
  };

  it('computes MTTA and MTTR from real acknowledged/resolved incidents', async () => {
    const resolvePath = async (id: string, summary: string) => {
      for (const to of ['investigating', 'mitigated', 'resolved'] as const) {
        const res = await transition(id, to, to === 'resolved' ? { resolutionSummary: summary } : {});
        expect(res.status, `resolve path ${to}`).toBe(200);
      }
    };

    // incident 1: ack after 10m, resolve after 60m
    const a = await mkIncident('MTTA probe one');
    env.clock.advance(10 * MINUTE);
    await transition(a, 'acknowledged');
    env.clock.advance(50 * MINUTE);
    await resolvePath(a, 'Fixed one.');

    // incident 2: ack after 20m, resolve after 90m
    const b = await mkIncident('MTTA probe two');
    env.clock.advance(20 * MINUTE);
    await transition(b, 'acknowledged');
    env.clock.advance(30 * MINUTE);
    await ping(); // keep the session alive across the long jump
    env.clock.advance(40 * MINUTE);
    await resolvePath(b, 'Fixed two.');

    const ov = (await api(env, { method: 'GET', url: '/api/analytics/overview', session: admin })).body as {
      mta: { count: number; avgMinutes: number | null };
      mttr: { count: number; avgMinutes: number | null };
    };
    expect(ov.mta.count).toBe(2);
    expect(ov.mta.avgMinutes).toBe(15); // (10 + 20) / 2
    expect(ov.mttr.count).toBe(2);
    expect(ov.mttr.avgMinutes).toBe(75); // (60 + 90) / 2
  });

  it('reports SLA compliance with met vs breached counts', async () => {
    // within-deadline incident (sev3 ack 120m): ack at 10m, resolve at 60m → met
    const good = await mkIncident('SLA met probe');
    env.clock.advance(10 * MINUTE);
    await transition(good, 'acknowledged');
    env.clock.advance(50 * MINUTE);
    await transition(good, 'resolved', { resolutionSummary: 'In time.' });

    // breached incident: sev1 ack 15m — ack at 60m → breached
    const bad = await mkIncident('SLA breached probe', 'sev1');
    env.clock.advance(30 * MINUTE);
    await ping();
    env.clock.advance(30 * MINUTE);
    await transition(bad, 'acknowledged');

    const ov = (await api(env, { method: 'GET', url: '/api/analytics/overview', session: admin })).body as {
      sla: { total: number; ack_met: number; ack_breached: number };
    };
    expect(ov.sla.total).toBe(2);
    expect(ov.sla.ack_met).toBe(1);
    expect(ov.sla.ack_breached).toBe(1);
  });

  it('computes work order backlog and overdue counts', async () => {
    await api(env, { method: 'POST', url: '/api/work-orders', session: admin, body: { title: 'Backlog A' } });
    const b = ((await api(env, { method: 'POST', url: '/api/work-orders', session: admin, body: { title: 'Backlog B', dueAt: env.clock.now() + HOUR } })).body as { id: string }).id;
    await api(env, { method: 'POST', url: `/api/work-orders/${b}/assign`, session: admin, body: { assigneeId: engineer.userId } });
    await api(env, { method: 'POST', url: `/api/work-orders/${b}/transitions`, session: engineer, body: { to: 'in_progress' } });

    const ov = (await api(env, { method: 'GET', url: '/api/analytics/overview', session: admin })).body as {
      work_order_backlog: { by_status: { status: string; count: number }[]; overdue: number };
    };
    const draft = ov.work_order_backlog.by_status.find((s) => s.status === 'draft');
    const inProgress = ov.work_order_backlog.by_status.find((s) => s.status === 'in_progress');
    expect(draft?.count).toBe(1);
    expect(inProgress?.count).toBe(1);
    expect(ov.work_order_backlog.overdue).toBe(0);

    // overdue: move past the due date (keeping each idle gap under the 1h TTL)
    env.clock.advance(30 * MINUTE);
    await ping();
    env.clock.advance(35 * MINUTE);
    const ov2 = (await api(env, { method: 'GET', url: '/api/analytics/overview', session: admin })).body as {
      work_order_backlog: { overdue: number };
    };
    expect(ov2.work_order_backlog.overdue).toBe(1);
  });

  it('tracks engineer utilization and inventory consumption from real activity', async () => {
    // engineer completes a WO that consumed reserved stock
    const wh = ((await api(env, { method: 'POST', url: '/api/warehouses', session: admin, body: { name: 'WH', code: 'WH' } })).body as { id: string }).id;
    const pr = ((await api(env, { method: 'POST', url: '/api/products', session: admin, body: { sku: 'UTIL-1', name: 'Util part' } })).body as { id: string }).id;
    await api(env, { method: 'POST', url: '/api/stock/receipts', session: admin, body: { warehouseId: wh, productId: pr, qty: 10 }, headers: { 'idempotency-key': 'r' } });
    const wo = ((await api(env, { method: 'POST', url: '/api/work-orders', session: admin, body: { title: 'Utilization WO' } })).body as { id: string }).id;
    await api(env, { method: 'POST', url: `/api/work-orders/${wo}/assign`, session: admin, body: { assigneeId: engineer.userId } });
    await api(env, {
      method: 'POST', url: `/api/work-orders/${wo}/reservations`, session: admin,
      body: { lines: [{ warehouseId: wh, productId: pr, qty: 3 }] }, headers: { 'idempotency-key': 'res' },
    });
    await api(env, { method: 'POST', url: `/api/work-orders/${wo}/transitions`, session: engineer, body: { to: 'in_progress' } });
    await api(env, { method: 'POST', url: `/api/work-orders/${wo}/transitions`, session: engineer, body: { to: 'completed', completionNotes: 'Done.' } });
    // utilization counts completed-and-APPROVED work in range
    await api(env, { method: 'POST', url: `/api/work-orders/${wo}/transitions`, session: admin, body: { to: 'approved' } });

    const ov = (await api(env, { method: 'GET', url: '/api/analytics/overview', session: admin })).body as {
      engineer_utilization: { user_id: string; completed_in_range: number }[];
      inventory_consumption: { by_product: { sku: string; consumed_qty: number }[] };
    };
    const eng = ov.engineer_utilization.find((u) => u.user_id === engineer.userId);
    expect(eng?.completed_in_range).toBe(1);
    const consumed = ov.inventory_consumption.by_product.find((p) => p.sku === 'UTIL-1');
    expect(consumed?.consumed_qty).toBe(3);
  });

  it('reports asset availability from real asset states', async () => {
    const region = ((await api(env, { method: 'POST', url: '/api/regions', session: admin, body: { name: 'R', code: 'R' } })).body as { id: string }).id;
    const site = ((await api(env, { method: 'POST', url: '/api/sites', session: admin, body: { name: 'S', code: 'S', regionId: region } })).body as { id: string }).id;
    const a1 = ((await api(env, { method: 'POST', url: '/api/assets', session: admin, body: { name: 'A1', category: 'generator', siteId: site, criticality: 'high' } })).body as { id: string }).id;
    await api(env, { method: 'POST', url: '/api/assets', session: admin, body: { name: 'A2', category: 'generator', siteId: site, criticality: 'low' } });
    // degrade A1 with a linked sev1 incident
    await api(env, { method: 'POST', url: '/api/incidents', session: admin, body: { title: 'Down the generator', severity: 'sev1', assetId: a1 } });

    const ov = (await api(env, { method: 'GET', url: '/api/analytics/overview', session: admin })).body as {
      asset_availability: { operational: number; total_active: number; availability_pct: number; by_status: { status: string; count: number }[] };
    };
    expect(ov.asset_availability.total_active).toBe(2);
    expect(ov.asset_availability.operational).toBe(1);
    expect(ov.asset_availability.availability_pct).toBe(50);
    expect(ov.asset_availability.by_status.find((s) => s.status === 'down')?.count).toBe(1);
  });

  it('exports CSV for each metric with headers and data rows', async () => {
    await mkIncident('CSV probe incident');
    for (const metric of ['open_incidents', 'mta', 'mttr', 'sla', 'backlog', 'engineers', 'inventory', 'assets', 'trend'] as const) {
      const res = await api(env, { method: 'GET', url: `/api/analytics/export.csv?metric=${metric}`, session: admin });
      expect(res.status, metric).toBe(200);
      const text = String(res.body);
      expect(text.split('\n')[0], `${metric} has a header row`).toContain(',');
    }
    const inc = await api(env, { method: 'GET', url: '/api/analytics/export.csv?metric=open_incidents', session: admin });
    expect(String(inc.body).split('\n').length).toBeGreaterThan(1); // header + data
    // download disposition set
    expect(String((inc.headers as Record<string, string>)['content-disposition'] ?? '')).toContain('attachment');
  });

  it('audit export produces CSV with redacted payloads only', async () => {
    await mkIncident('Audit CSV probe');
    const res = await api(env, { method: 'GET', url: '/api/audit/export.csv', session: admin });
    expect(res.status).toBe(200);
    const text = String(res.body);
    expect(text).toContain('action');
    expect(text.toLowerCase()).not.toContain('password');
    expect(text).not.toContain(admin.csrf);
    expect(String((res.headers as Record<string, string>)['content-disposition'] ?? '')).toContain('attachment');
  });

  it('audit trail never contains secrets across the whole flow', async () => {
    // password change + login flows happened in beforeEach; scan ALL audit rows
    await api(env, {
      method: 'PUT', url: '/api/auth/password', session: admin,
      body: { currentPassword: 'AcmePass123', newPassword: 'AcmePass999' },
    });
    // password change revoked all sessions — log in again with the new password
    admin = await env.login('boss@acme.test', 'AcmePass999');
    const audit = (await api(env, { method: 'GET', url: '/api/audit?limit=200', session: admin })).body as { rows: Record<string, unknown>[] };
    expect(audit.rows.length).toBeGreaterThan(0);
    const raw = JSON.stringify(audit.rows);
    expect(raw).not.toContain('AcmePass123');
    expect(raw).not.toContain('AcmePass999');
    expect(raw).not.toContain('scrypt$');
    expect(raw.toLowerCase()).not.toContain('"password"');
    expect(raw).not.toContain(admin.csrf);
    // session tokens: stored hashes only — no raw token appears anywhere
    expect(raw).not.toContain('atlas_session');
  });

  it('incident trend buckets recent days', async () => {
    await mkIncident('Trend probe one');
    env.clock.advance(30 * MINUTE);
    await ping();
    env.clock.advance(30 * MINUTE);
    await mkIncident('Trend probe two');
    const ov = (await api(env, { method: 'GET', url: '/api/analytics/overview', session: admin })).body as {
      incident_trend: { day: string; created: number; resolved: number }[];
    };
    expect(ov.incident_trend.length).toBeGreaterThanOrEqual(30);
    const createdTotal = ov.incident_trend.reduce((s, d) => s + d.created, 0);
    expect(createdTotal).toBe(2);
  });
});