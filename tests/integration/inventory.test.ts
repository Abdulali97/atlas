import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestEnv, api, type TestEnv, type Session } from '../helpers.ts';

/**
 * Inventory transactional invariants:
 * no negative stock, no over-reservation, no double-consume, release restores,
 * atomic transfers, immutable ledger, idempotency, low-stock alerts.
 */
describe('inventory', () => {
  let env: TestEnv;
  let admin: Session;
  let invManager: Session;
  let wh1: string;
  let wh2: string;
  let sku: string;

  beforeEach(async () => {
    env = await createTestEnv();
    await env.createUser('boss@acme.test', 'AcmePass123', { orgName: 'Acme', orgSlug: 'acme' });
    admin = await env.login('boss@acme.test', 'AcmePass123');
    await env.createUser('inv@acme.test', 'InvPass1234', { orgId: admin.orgId, role: 'inventory_manager', name: 'Ivy Inventory' });
    invManager = await env.login('inv@acme.test', 'InvPass1234');
    wh1 = ((await api(env, { method: 'POST', url: '/api/warehouses', session: admin, body: { name: 'Main WH', code: 'MAIN' } })).body as { id: string }).id;
    wh2 = ((await api(env, { method: 'POST', url: '/api/warehouses', session: admin, body: { name: 'Depot', code: 'DEP' } })).body as { id: string }).id;
    sku = ((await api(env, { method: 'POST', url: '/api/products', session: admin, body: { sku: 'FLT-9', name: 'Filter 9', reorderPoint: 5 } })).body as { id: string }).id;
  });
  afterEach(() => env.close());

  const receive = (warehouseId: string, qty: number, key: string) =>
    api(env, {
      method: 'POST', url: '/api/stock/receipts', session: invManager,
      body: { warehouseId, productId: sku, qty }, headers: { 'idempotency-key': key },
    });
  const stock = (warehouseId: string) => env.db.get(
    'SELECT on_hand, reserved FROM stock_levels WHERE warehouse_id = ? AND product_id = ?',
    warehouseId, sku) as { on_hand: number; reserved: number } | undefined;
  const movements = (opts: Record<string, string> = {}) => {
    const qs = new URLSearchParams({ productId: sku, ...opts }).toString();
    return api(env, { method: 'GET', url: `/api/stock/movements?${qs}`, session: admin });
  };
  const createWo = (title: string) =>
    api(env, { method: 'POST', url: '/api/work-orders', session: admin, body: { title } });
  const reserve = (woId: string, warehouseId: string, qty: number, key: string) =>
    api(env, {
      method: 'POST', url: `/api/work-orders/${woId}/reservations`, session: invManager,
      body: { lines: [{ warehouseId, productId: sku, qty }] }, headers: { 'idempotency-key': key },
    });

  it('records receipts and adjustments in the ledger with correct balances', async () => {
    expect((await receive(wh1, 20, 'r1')).status).toBe(201);
    expect(stock(wh1)).toMatchObject({ on_hand: 20, reserved: 0 });

    const adjusted = await api(env, {
      method: 'POST', url: '/api/stock/adjustments', session: invManager,
      body: { warehouseId: wh1, productId: sku, newOnHand: 18, reason: 'Cycle count found 2 short' },
      headers: { 'idempotency-key': 'a1' },
    });
    expect(adjusted.status).toBe(200);
    expect(stock(wh1)).toMatchObject({ on_hand: 18, reserved: 0 });

    const led = (await movements({ kind: 'receipt' })).body as { rows: { kind: string; on_hand_delta: number }[] };
    expect(led.rows).toHaveLength(1);
    expect(led.rows[0]!.on_hand_delta).toBe(20);
    const adj = (await movements({ kind: 'adjustment' })).body as { rows: { on_hand_delta: number }[] };
    expect(adj.rows[0]!.on_hand_delta).toBe(-2);
  });

  it('refuses adjustments below reserved quantity (no negative available)', async () => {
    await receive(wh1, 10, 'r1');
    const wo = (await createWo('Reserve guard WO')).body as { id: string };
    expect((await reserve(wo.id, wh1, 8, 'res1')).status).toBe(201);
    const bad = await api(env, {
      method: 'POST', url: '/api/stock/adjustments', session: invManager,
      body: { warehouseId: wh1, productId: sku, newOnHand: 5, reason: 'Would go below reserved 8' },
      headers: { 'idempotency-key': 'a1' },
    });
    expect(bad.status).toBe(409);
    expect(stock(wh1)).toMatchObject({ on_hand: 10, reserved: 8 });
  });

  it('blocks over-reservation and duplicate active reservations', async () => {
    await receive(wh1, 5, 'r1');
    const wo = (await createWo('Over-reserve WO')).body as { id: string };
    expect((await reserve(wo.id, wh1, 5, 'res1')).status).toBe(201);
    const over = await reserve(wo.id, wh1, 1, 'res2');
    expect(over.status).toBe(409);
    // same line again on the same WO → duplicate reservation conflict
    const dup = await reserve(wo.id, wh1, 1, 'res3');
    expect(dup.status).toBe(409);
    expect((dup.body as { error: { code: string } }).error.code).toBe('duplicate_reservation');
    expect(stock(wh1)).toMatchObject({ on_hand: 5, reserved: 5 });
  });

  it('release restores availability and consume decrements on-hand exactly once', async () => {
    await receive(wh1, 10, 'r1');
    const wo = (await createWo('Release/consume WO')).body as { id: string };
    expect((await reserve(wo.id, wh1, 4, 'res1')).status).toBe(201);
    expect(stock(wh1)).toMatchObject({ on_hand: 10, reserved: 4 });

    const list = (await api(env, { method: 'GET', url: '/api/reservations?workOrderId=' + wo.id, session: admin })).body as { rows: { id: string; status: string }[] };
    const resId = list.rows[0]!.id;

    const released = await api(env, { method: 'POST', url: `/api/reservations/${resId}/release`, session: invManager });
    expect(released.status).toBe(200);
    expect(stock(wh1)).toMatchObject({ on_hand: 10, reserved: 0 });

    // re-reserve and consume
    expect((await reserve(wo.id, wh1, 4, 'res2')).status).toBe(201);
    const consumed = await api(env, { method: 'POST', url: `/api/reservations/${resId === '' ? '' : list.rows[0]!.id}/consume`, session: invManager });
    // the released reservation cannot be consumed again
    expect(consumed.status).toBe(409);
    const res2 = (await api(env, { method: 'GET', url: '/api/reservations?workOrderId=' + wo.id + '&status=active', session: admin })).body as { rows: { id: string }[] };
    const consume2 = await api(env, { method: 'POST', url: `/api/reservations/${res2.rows[0]!.id}/consume`, session: invManager });
    expect(consume2.status).toBe(200);
    expect(stock(wh1)).toMatchObject({ on_hand: 6, reserved: 0 });
    // double-consume is blocked
    const again = await api(env, { method: 'POST', url: `/api/reservations/${res2.rows[0]!.id}/consume`, session: invManager });
    expect(again.status).toBe(409);
    expect(stock(wh1)).toMatchObject({ on_hand: 6, reserved: 0 });
  });

  it('transfers are atomic, ledger-grouped, and cannot move reserved stock', async () => {
    await receive(wh1, 10, 'r1');
    const wo = (await createWo('Transfer guard WO')).body as { id: string };
    expect((await reserve(wo.id, wh1, 8, 'res1')).status).toBe(201); // only 2 available

    const over = await api(env, {
      method: 'POST', url: '/api/stock/transfers', session: invManager,
      body: { fromWarehouseId: wh1, toWarehouseId: wh2, productId: sku, qty: 5 },
      headers: { 'idempotency-key': 't1' },
    });
    expect(over.status).toBe(409);
    expect(stock(wh1)).toMatchObject({ on_hand: 10, reserved: 8 });
    expect(stock(wh2)).toBeUndefined();

    const ok = await api(env, {
      method: 'POST', url: '/api/stock/transfers', session: invManager,
      body: { fromWarehouseId: wh1, toWarehouseId: wh2, productId: sku, qty: 2, reason: 'Depot restock' },
      headers: { 'idempotency-key': 't2' },
    });
    expect(ok.status).toBe(201);
    // transfer_out decrements on_hand by 2: available (10-8=2) went to 0
    expect(stock(wh1)).toMatchObject({ on_hand: 8, reserved: 8 });
    expect(stock(wh2)).toMatchObject({ on_hand: 2, reserved: 0 });

    const led = (await movements()).body as { rows: { kind: string; on_hand_delta: number; transfer_id: string | null }[] };
    const outs = led.rows.filter((r) => r.kind === 'transfer_out');
    const ins = led.rows.filter((r) => r.kind === 'transfer_in');
    expect(outs).toHaveLength(1);
    expect(ins).toHaveLength(1);
    expect(outs[0]!.transfer_id).toBeTruthy();
    expect(outs[0]!.transfer_id).toBe(ins[0]!.transfer_id);
    expect(outs[0]!.on_hand_delta).toBe(-2);
    expect(ins[0]!.on_hand_delta).toBe(2);
  });

  it('idempotency replays a receipt without creating a second movement', async () => {
    const first = await receive(wh1, 7, 'same-key');
    expect(first.status).toBe(201);
    const second = await receive(wh1, 7, 'same-key');
    expect(second.status).toBe(201);
    expect(stock(wh1)).toMatchObject({ on_hand: 7, reserved: 0 });
    const led = (await movements({ kind: 'receipt' })).body as { rows: unknown[] };
    expect(led.rows).toHaveLength(1);
  });

  it('low-stock scan raises and resolves alerts', async () => {
    await receive(wh1, 3, 'r1'); // reorder point 5 → low
    const scan = await api(env, { method: 'POST', url: '/api/inventory/scan', session: admin });
    expect([200, 202]).toContain(scan.status);
    // run the queued job(s)
    await env.runner.tickOnce();
    const alerts = (await api(env, { method: 'GET', url: '/api/inventory/alerts', session: admin })).body as {
      alerts: { kind: string; resolved: number; product_id?: string }[];
      lowStock?: unknown[];
    };
    expect(alerts.alerts.some((a) => a.kind === 'low_stock' && a.resolved === 0), 'open low-stock alert').toBe(true);

    // restock above the reorder point → next scan (new minute bucket) resolves the alert
    await receive(wh1, 10, 'r2');
    env.clock.advance(60_000);
    await api(env, { method: 'POST', url: '/api/inventory/scan', session: admin });
    await env.runner.tickOnce();
    const alerts2 = (await api(env, { method: 'GET', url: '/api/inventory/alerts', session: admin })).body as {
      alerts: { kind: string; resolved: number }[];
    };
    expect(alerts2.alerts.every((a) => !(a.kind === 'low_stock' && a.resolved === 0)), 'alert resolved after restock').toBe(true);
  });

  it('ledger and stock_levels never disagree', async () => {
    await receive(wh1, 12, 'r1');
    await api(env, {
      method: 'POST', url: '/api/stock/adjustments', session: invManager,
      body: { warehouseId: wh1, productId: sku, newOnHand: 15, reason: 'Found a missing pallet' },
      headers: { 'idempotency-key': 'a1' },
    });
    const wo = (await createWo('Ledger reconcile WO')).body as { id: string };
    expect((await reserve(wo.id, wh1, 5, 'res1')).status).toBe(201);
    // reserving stock that does not exist anywhere must fail cleanly
    const ghost = await api(env, {
      method: 'POST', url: `/api/work-orders/${wo.id}/reservations`, session: invManager,
      body: { lines: [{ warehouseId: wh2, productId: sku, qty: 2 }] }, headers: { 'idempotency-key': 'res2' },
    });
    expect(ghost.status).toBe(409);

    const led = (await movements()).body as { rows: { kind: string; on_hand_delta: number; warehouse_id: string }[] };
    const perWh: Record<string, number> = {};
    for (const m of led.rows) perWh[m.warehouse_id] = (perWh[m.warehouse_id] ?? 0) + Number(m.on_hand_delta);
    for (const [wh, sum] of Object.entries(perWh)) {
      const sl = env.db.get('SELECT on_hand FROM stock_levels WHERE warehouse_id = ? AND product_id = ?', wh, sku) as { on_hand: number } | undefined;
      expect(Number(sl?.on_hand ?? 0), `ledger sum for ${wh} reconciles with stock_levels`).toBe(sum);
    }
  });
});