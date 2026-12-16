import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestEnv, api, type TestEnv, type Session } from '../helpers.ts';

/**
 * Server-enforced tenant isolation + role-based access control.
 * Every cross-tenant attempt must fail with 404 (never leak existence) or 403.
 */
describe('tenant isolation & RBAC', () => {
  let env: TestEnv;
  let acme: Session;   // org A admin
  let globex: Session; // org B admin
  let acmeEngineer: Session;
  let acmeAuditor: Session;
  let acmeDispatcher: Session;
  let acmeInventory: Session;
  let assetId: string;
  let incidentId: string;
  let workOrderId: string;

  beforeEach(async () => {
    env = await createTestEnv();
    await env.createUser('boss@acme.test', 'AcmePass123', { orgName: 'Acme', orgSlug: 'acme' });
    await env.createUser('boss@globex.test', 'GlobexPass123', { orgName: 'Globex', orgSlug: 'globex' });
    acme = await env.login('boss@acme.test', 'AcmePass123');
    globex = await env.login('boss@globex.test', 'GlobexPass123');

    await env.createUser('eng@acme.test', 'EngPass1234', { orgId: acme.orgId, role: 'engineer', name: 'Eva Engineer' });
    await env.createUser('eng2@acme.test', 'Eng2Pass1234', { orgId: acme.orgId, role: 'engineer', name: 'Evan Engineer' });
    await env.createUser('aud@acme.test', 'AudPass1234', { orgId: acme.orgId, role: 'auditor', name: 'Adam Auditor' });
    await env.createUser('disp@acme.test', 'DispPass1234', { orgId: acme.orgId, role: 'dispatcher', name: 'Casey Dispatcher' });
    await env.createUser('inv@acme.test', 'InvPass1234', { orgId: acme.orgId, role: 'inventory_manager', name: 'Ivy Inventory' });
    acmeEngineer = await env.login('eng@acme.test', 'EngPass1234');
    acmeAuditor = await env.login('aud@acme.test', 'AudPass1234');
    acmeDispatcher = await env.login('disp@acme.test', 'DispPass1234');
    acmeInventory = await env.login('inv@acme.test', 'InvPass1234');

    // Seed a small Acme world.
    const region = (await api(env, { method: 'POST', url: '/api/regions', session: acme, body: { name: 'North', code: 'N' } })).body as { id: string };
    const site = (await api(env, { method: 'POST', url: '/api/sites', session: acme, body: { name: 'DC1', code: 'DC1', regionId: region.id } })).body as { id: string };
    const asset = (await api(env, { method: 'POST', url: '/api/assets', session: acme, body: { name: 'Gen 1', category: 'generator', siteId: site.id, criticality: 'high' } })).body as { id: string };
    assetId = asset.id;
    const incident = (await api(env, {
      method: 'POST', url: '/api/incidents', session: acme,
      body: { title: 'Generator fuel starvation', severity: 'sev2', assetId },
    })).body as { id: string };
    incidentId = incident.id;
    const wo = (await api(env, {
      method: 'POST', url: '/api/work-orders', session: acme,
      body: { title: 'Refuel generator', priority: 'high', assetId, incidentId },
    })).body as { id: string };
    workOrderId = wo.id;
  });
  afterEach(() => env.close());

  describe('cross-tenant access (org B token → org A data)', () => {
    // kind: 'list' → 200 with zero org-B-visible rows (isolation, not hiding the endpoint);
    //       'detail' → 404 (never leak existence of another org's row); 'write' → any 4xx, never 2xx.
    const attempts: [string, 'GET' | 'POST', string, 'list' | 'detail' | 'write', unknown?][] = [
      ['assets', 'GET', '/api/assets', 'list'],
      ['asset detail', 'GET', `/api/assets/${assetId}`, 'detail'],
      ['incidents', 'GET', '/api/incidents', 'list'],
      ['incident detail', 'GET', `/api/incidents/${incidentId}`, 'detail'],
      ['work orders', 'GET', '/api/work-orders', 'list'],
      ['work order detail', 'GET', `/api/work-orders/${workOrderId}`, 'detail'],
      ['audit', 'GET', '/api/audit', 'list'],
      ['analytics', 'GET', '/api/analytics/overview', 'list'],
      ['users', 'GET', '/api/admin/users', 'list'],
      ['sla board', 'GET', '/api/sla/board', 'list'],
      ['inventory alerts', 'GET', '/api/inventory/alerts', 'list'],
      ['create asset in A', 'POST', '/api/assets', 'write', { name: 'X', category: 'other', siteId: 'fake' }],
      ['transition incident in A', 'POST', `/api/incidents/${incidentId}/transitions`, 'write', { to: 'acknowledged' }],
    ];

    for (const [name, method, url, kind, body] of attempts) {
      it(`blocks: ${name}`, async () => {
        const res = await api(env, { method, url, session: globex, ...(body !== undefined ? { body } : {}) });
        if (kind === 'list') {
          expect(res.status, 'list endpoint stays 200 but shows only the caller\'s org').toBe(200);
          const b = res.body as { rows?: Record<string, unknown>[] };
          const rows = b.rows ?? [];
          if (url === '/api/audit') {
            // org B has its own audit events (logins, etc.) — assert row-level scoping
            expect(rows.length, 'org B audit log is readable').toBeGreaterThan(0);
            for (const r of rows) expect(r.org_id, 'audit rows only from caller org').toBe(globex.orgId);
          } else {
            expect(rows, 'no cross-org rows may appear').toHaveLength(0);
          }
        } else if (kind === 'detail') {
          expect(res.status, 'detail GET cross-tenant must not leak existence').toBe(404);
        } else {
          expect(res.status >= 400, 'cross-org write must never succeed').toBe(true);
          expect(res.status).toBeLessThan(500);
        }
      });
    }

    it('org B sees none of org A rows in lists', async () => {
      const res = await api(env, { method: 'GET', url: '/api/incidents', session: globex });
      const body = res.body as { rows: unknown[] };
      expect(body.rows).toHaveLength(0);
    });

    it('cross-tenant id-guessing on detail endpoints 404s', async () => {
      const res = await api(env, { method: 'GET', url: `/api/incidents/${incidentId}`, session: globex });
      expect(res.status).toBe(404);
    });

    it('a user cannot forge org membership via client-supplied org ids', async () => {
      // PATCH with an unknown orgId field must be rejected (strict schema)
      const res = await api(env, {
        method: 'PATCH', url: `/api/assets/${assetId}`, session: acme,
        body: { name: 'Hacked', orgId: globex.orgId, expectedVersion: 0 },
      });
      expect(res.status).toBe(400);
      // and the asset is unchanged
      const check = await api(env, { method: 'GET', url: `/api/assets/${assetId}`, session: acme });
      expect((check.body as { name: string }).name).toBe('Gen 1');
    });
  });

  describe('RBAC enforcement', () => {
    it('auditor has read access but no writes', async () => {
      expect((await api(env, { method: 'GET', url: '/api/incidents', session: acmeAuditor })).status).toBe(200);
      const create = await api(env, {
        method: 'POST', url: '/api/incidents', session: acmeAuditor,
        body: { title: 'Auditor should not create', severity: 'sev3' },
      });
      expect(create.status).toBe(403);
    });

    it('auditor cannot see audit? — auditor HAS audit:read', async () => {
      expect((await api(env, { method: 'GET', url: '/api/audit', session: acmeAuditor })).status).toBe(200);
    });

    it('engineer can read own work order but not create users', async () => {
      const users = await api(env, { method: 'GET', url: '/api/admin/users', session: acmeEngineer });
      expect(users.status).toBe(403);
      const wo = await api(env, { method: 'GET', url: `/api/work-orders/${workOrderId}`, session: acmeEngineer });
      expect(wo.status).toBe(200);
    });

    it('engineer cannot transition someone else’s work order', async () => {
      const others = (await api(env, { method: 'GET', url: '/api/admin/users', session: acme })).body as { id: string; role: string }[];
      const otherEng = others.find((u) => u.id !== acmeEngineer.userId && u.role === 'engineer');
      expect(otherEng, 'second engineer must exist').toBeTruthy();
      const assigned = await api(env, {
        method: 'POST', url: `/api/work-orders/${workOrderId}/assign`, session: acme, body: { assigneeId: otherEng!.id },
      });
      expect(assigned.status).toBe(200);
      const res = await api(env, {
        method: 'POST', url: `/api/work-orders/${workOrderId}/transitions`, session: acmeEngineer,
        body: { to: 'in_progress' },
      });
      expect(res.status).toBe(403);
    });

    it('dispatcher cannot resolve incidents (needs triage/resolve)', async () => {
      const res = await api(env, {
        method: 'POST', url: `/api/incidents/${incidentId}/transitions`, session: acmeDispatcher,
        body: { to: 'acknowledged' },
      });
      expect(res.status).toBe(403);
    });

    it('dispatcher can create incidents and assign work orders', async () => {
      const created = await api(env, {
        method: 'POST', url: '/api/incidents', session: acmeDispatcher,
        body: { title: 'Dispatcher reported outage', severity: 'sev3' },
      });
      expect(created.status).toBe(201);
      const assign = await api(env, {
        method: 'POST', url: `/api/work-orders/${workOrderId}/assign`, session: acmeDispatcher,
        body: { assigneeId: acmeEngineer.userId },
      });
      expect(assign.status).toBe(200);
    });

    it('inventory manager cannot execute work order transitions', async () => {
      const res = await api(env, {
        method: 'POST', url: `/api/work-orders/${workOrderId}/transitions`, session: acmeInventory,
        body: { to: 'completed', completionNotes: 'n/a' },
      });
      expect(res.status).toBe(403);
    });

    it('inventory manager can receive stock but admin cannot skip permissions', async () => {
      const wh = (await api(env, { method: 'POST', url: '/api/warehouses', session: acme, body: { name: 'WH1', code: 'WH1' } })).body as { id: string };
      const pr = (await api(env, { method: 'POST', url: '/api/products', session: acme, body: { sku: 'SKU-1', name: 'Cable' } })).body as { id: string };
      const receipt = await api(env, {
        method: 'POST', url: '/api/stock/receipts', session: acmeInventory,
        body: { warehouseId: wh.id, productId: pr.id, qty: 10 },
        headers: { 'idempotency-key': 'k1' },
      });
      expect(receipt.status).toBe(201);
      // engineer cannot receive stock
      const denied = await api(env, {
        method: 'POST', url: '/api/stock/receipts', session: acmeEngineer,
        body: { warehouseId: wh.id, productId: pr.id, qty: 10 },
        headers: { 'idempotency-key': 'k2' },
      });
      expect(denied.status).toBe(403);
    });

    it('mutations require the CSRF header', async () => {
      const res = await env.app.inject({
        method: 'POST', url: '/api/incidents',
        headers: { cookie: acme.cookie },
        payload: { title: 'CSRF attempt here', severity: 'sev3' },
      });
      expect(res.statusCode).toBe(403);
    });

    it('mutations with a wrong CSRF header are rejected', async () => {
      const res = await api(env, {
        method: 'POST', url: '/api/incidents', session: acme,
        headers: { 'x-csrf-token': 'forged-token' },
        body: { title: 'CSRF attempt here', severity: 'sev3' },
      });
      expect(res.status).toBe(403);
    });

    it('unauthenticated requests are rejected everywhere', async () => {
      for (const url of ['/api/assets', '/api/incidents', '/api/work-orders', '/api/audit', '/api/analytics/overview', '/api/admin/users']) {
        const res = await api(env, { method: 'GET', url });
        expect(res.status, url).toBe(401);
      }
    });
  });
});