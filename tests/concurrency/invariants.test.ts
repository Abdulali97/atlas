import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestEnv, api, type TestEnv, type Session, MINUTE } from '../helpers.ts';
import { enqueue } from '../../src/jobs/queue.ts';
import { JobRunner } from '../../src/jobs/runner.ts';
import type { JobHandler } from '../../src/jobs/runner.ts';

/**
 * Concurrency invariants under simultaneous requests (fired with Promise.all
 * so requests interleave at every await point). The durable guarantees come
 * from BEGIN IMMEDIATE transactions + conditional UPDATEs; these tests prove
 * the invariants hold even when requests race:
 *
 *  - two concurrent requests for the FINAL item → exactly one succeeds
 *  - duplicate idempotent requests → one execution, consistent replay
 *  - conflicting work-order updates → optimistic concurrency picks one winner
 *  - two workers claiming the same queue → a job runs exactly once
 */
describe('concurrency invariants', () => {
  let env: TestEnv;
  let admin: Session;
  let wh: string;
  let sku: string;

  beforeEach(async () => {
    env = await createTestEnv();
    await env.createUser('boss@acme.test', 'AcmePass123', { orgName: 'Acme', orgSlug: 'acme' });
    admin = await env.login('boss@acme.test', 'AcmePass123');
    wh = ((await api(env, { method: 'POST', url: '/api/warehouses', session: admin, body: { name: 'WH', code: 'WH' } })).body as { id: string }).id;
    sku = ((await api(env, { method: 'POST', url: '/api/products', session: admin, body: { sku: 'LAST-1', name: 'Last item' } })).body as { id: string }).id;
    await api(env, {
      method: 'POST', url: '/api/stock/receipts', session: admin,
      body: { warehouseId: wh, productId: sku, qty: 1 }, headers: { 'idempotency-key': 'seed' },
    });
  });
  afterEach(() => env.close());

  const stock = () => env.db.get(
    'SELECT on_hand, reserved FROM stock_levels WHERE warehouse_id = ? AND product_id = ?', wh, sku) as { on_hand: number; reserved: number };

  it('two concurrent reservations for the final item: exactly one succeeds', async () => {
    const woA = ((await api(env, { method: 'POST', url: '/api/work-orders', session: admin, body: { title: 'Racer A WO' } })).body as { id: string }).id;
    const woB = ((await api(env, { method: 'POST', url: '/api/work-orders', session: admin, body: { title: 'Racer B WO' } })).body as { id: string }).id;

    const [a, b] = await Promise.all([
      api(env, {
        method: 'POST', url: `/api/work-orders/${woA}/reservations`, session: admin,
        body: { lines: [{ warehouseId: wh, productId: sku, qty: 1 }] }, headers: { 'idempotency-key': 'ra' },
      }),
      api(env, {
        method: 'POST', url: `/api/work-orders/${woB}/reservations`, session: admin,
        body: { lines: [{ warehouseId: wh, productId: sku, qty: 1 }] }, headers: { 'idempotency-key': 'rb' },
      }),
    ]);

    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect(stock()).toMatchObject({ on_hand: 1, reserved: 1 });

    // exactly one reservation row, one reserve movement
    const res = env.db.all('SELECT id FROM inventory_reservations WHERE work_order_id IN (?, ?)', woA, woB);
    expect(res).toHaveLength(1);
    const mov = env.db.all("SELECT id FROM inventory_movements WHERE kind = 'reserve' AND product_id = ?", sku);
    expect(mov).toHaveLength(1);
  });

  it('concurrent requests sharing one idempotency key execute the operation once', async () => {
    const [a, b] = await Promise.all([
      api(env, {
        method: 'POST', url: '/api/stock/receipts', session: admin,
        body: { warehouseId: wh, productId: sku, qty: 5 }, headers: { 'idempotency-key': 'dupe' },
      }),
      api(env, {
        method: 'POST', url: '/api/stock/receipts', session: admin,
        body: { warehouseId: wh, productId: sku, qty: 5 }, headers: { 'idempotency-key': 'dupe' },
      }),
    ]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    // one execution → on_hand 1 + 5 = 6 (not 11)
    expect(stock().on_hand).toBe(6);
    // seed receipt + exactly one dupe-key receipt movement
    const mov = env.db.all("SELECT id FROM inventory_movements WHERE kind = 'receipt' AND product_id = ?", sku);
    expect(mov).toHaveLength(2);
    // and exactly one stored idempotency record
    const keys = env.db.get("SELECT COUNT(*) AS c FROM idempotency_keys WHERE `key` = 'dupe'") as { c: number };
    expect(Number(keys.c)).toBe(1);
  });

  it('concurrent conflicting WO updates: OCC lets exactly one writer win', async () => {
    const wo = ((await api(env, { method: 'POST', url: '/api/work-orders', session: admin, body: { title: 'Race update WO' } })).body as { id: string; version: number }).id;
    const version = ((await api(env, { method: 'GET', url: `/api/work-orders/${wo}`, session: admin })).body as { version: number }).version;
    const [a, b] = await Promise.all([
      api(env, { method: 'PATCH', url: `/api/work-orders/${wo}`, session: admin, body: { priority: 'high', expectedVersion: version } }),
      api(env, { method: 'PATCH', url: `/api/work-orders/${wo}`, session: admin, body: { priority: 'urgent', expectedVersion: version } }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const final = (await api(env, { method: 'GET', url: `/api/work-orders/${wo}`, session: admin })).body as { priority: string; version: number };
    expect(['high', 'urgent']).toContain(final.priority);
    expect(final.version).toBe(version + 1); // exactly one increment
  });

  it('two workers racing the queue run a job exactly once', async () => {
    let runs = 0;
    const handlers: Record<string, JobHandler> = {
      race_job: async () => {
        runs++;
        await new Promise((r) => setTimeout(r, 5)); // widen the claim window
      },
    };
    const r1 = new JobRunner(env.db, env.clock, { handlers, pollMs: 10_000 });
    const r2 = new JobRunner(env.db, env.clock, { handlers, pollMs: 10_000 });
    enqueue(env.db, env.clock, { type: 'race_job' });
    await Promise.all([r1.tickOnce(), r2.tickOnce()]);
    expect(runs).toBe(1);
    const stats = env.db.get("SELECT status, COUNT(*) AS c FROM jobs GROUP BY status") as { status: string; c: number };
    expect(stats).toMatchObject({ status: 'succeeded', c: 1 });
  });

  it('concurrent incident transitions from the same state: exactly one is applied', async () => {
    const inc = ((await api(env, {
      method: 'POST', url: '/api/incidents', session: admin, body: { title: 'Transition race probe', severity: 'sev3' },
    })).body as { id: string }).id;
    const [a, b] = await Promise.all([
      api(env, { method: 'POST', url: `/api/incidents/${inc}/transitions`, session: admin, body: { to: 'acknowledged' } }),
      api(env, { method: 'POST', url: `/api/incidents/${inc}/transitions`, session: admin, body: { to: 'acknowledged' } }),
    ]);
    const statuses = [a.status, b.status].sort();
    // winner 200; loser rejected (OCC conflict or invalid transition from the new state)
    expect(statuses).toEqual([200, expect.any(Number)]);
    expect(a.status === 200 ? b.status : a.status).not.toBe(200);
    const final = (await api(env, { method: 'GET', url: `/api/incidents/${inc}`, session: admin })).body as { status: string; version: number };
    expect(final.status).toBe('acknowledged');
    expect(final.version).toBe(1); // exactly one transition applied
    const events = env.db.all(
      "SELECT id FROM incident_events WHERE incident_id = ? AND type = 'status_changed'", inc);
    expect(events).toHaveLength(1);
    void MINUTE;
  });
});