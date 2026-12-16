import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestEnv, api, type TestEnv, type Session } from '../helpers.ts';

/**
 * Work orders: creation + idempotency, OCC, state machine, checklist gating,
 * completion notes, assignment, supervisor approval (separation of duties),
 * rejection/cancellation rules, inventory consume/release on completion,
 * status history, and explainable engineer recommendations.
 */
describe('work orders', () => {
  let env: TestEnv;
  let admin: Session;
  let engineer: Session;
  let otherAdmin: Session;

  beforeEach(async () => {
    env = await createTestEnv();
    await env.createUser('boss@acme.test', 'AcmePass123', { orgName: 'Acme', orgSlug: 'acme' });
    admin = await env.login('boss@acme.test', 'AcmePass123');
    await env.createUser('eng@acme.test', 'EngPass1234', { orgId: admin.orgId, role: 'engineer', name: 'Eva Engineer' });
    engineer = await env.login('eng@acme.test', 'EngPass1234');
    await env.createUser('boss2@acme.test', 'AcmePass456', { orgId: admin.orgId, role: 'admin', name: 'Bo Second' });
    otherAdmin = await env.login('boss2@acme.test', 'AcmePass456');
    // known skill catalog entry (required skills must reference catalog skills)
    await api(env, { method: 'POST', url: '/api/admin/skills', session: admin, body: { name: 'diesel' } });
  });
  afterEach(() => env.close());

  const createWo = (body: Record<string, unknown>, headers?: Record<string, string>) =>
    api(env, { method: 'POST', url: '/api/work-orders', session: admin, body, headers });

  it('creates a work order with number, checklist and required skills', async () => {
    const res = await createWo({
      title: 'Replace fuel filter', priority: 'high',
      checklist: ['Drain bowl', 'Replace element', 'Prime pump'],
      requiredSkills: ['diesel'],
    });
    expect(res.status).toBe(201);
    const wo = res.body as { id: string; number: string; status: string; checklist: { label: string; done: boolean }[]; required_skills: string[] };
    expect(wo.number).toMatch(/^WO-\d{4}$/);
    expect(wo.status).toBe('draft');
    expect(wo.checklist).toHaveLength(3);
    expect(wo.checklist.every((c) => !c.done)).toBe(true);
    expect(wo.required_skills).toContain('diesel');
  });

  it('replays an idempotent create and rejects key reuse with a different body', async () => {
    const body = { title: 'Idempotent pump swap', priority: 'medium' };
    const first = await createWo(body, { 'idempotency-key': 'k-wo-1' });
    expect(first.status).toBe(201);
    const second = await createWo(body, { 'idempotency-key': 'k-wo-1' });
    expect(second.status).toBe(201);
    expect((second.body as { id: string }).id).toBe((first.body as { id: string }).id);
    const list = await api(env, { method: 'GET', url: '/api/work-orders', session: admin });
    expect((list.body as { total: number }).total).toBe(1);

    const reuse = await createWo({ title: 'Different body same key', priority: 'low' }, { 'idempotency-key': 'k-wo-1' });
    expect(reuse.status).toBe(409);
    expect((reuse.body as { error: { code: string } }).error.code).toBe('idempotency_key_reuse');
  });

  it('enforces optimistic concurrency on PATCH', async () => {
    const wo = (await createWo({ title: 'OCC work order' })).body as { id: string; version: number };
    const ok = await api(env, { method: 'PATCH', url: `/api/work-orders/${wo.id}`, session: admin, body: { priority: 'high', expectedVersion: wo.version } });
    expect(ok.status).toBe(200);
    const stale = await api(env, { method: 'PATCH', url: `/api/work-orders/${wo.id}`, session: admin, body: { priority: 'urgent', expectedVersion: wo.version } });
    expect(stale.status).toBe(409);
    expect((stale.body as { error: { code: string } }).error.code).toBe('version_conflict');
  });

  it('rejects invalid transitions with 422', async () => {
    const wo = (await createWo({ title: 'Bad transition WO' })).body as { id: string };
    const bad = await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: admin, body: { to: 'completed', completionNotes: 'x' } });
    expect(bad.status).toBe(422);
  });

  it('runs the full lifecycle draft → assigned → scheduled → in_progress → completed → approved', async () => {
    const wo = (await createWo({
      title: 'Full lifecycle WO',
      checklist: ['Lock out', 'Swap part', 'Test run'],
    })).body as { id: string; version: number };

    const assigned = await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/assign`, session: admin, body: { assigneeId: engineer.userId } });
    expect(assigned.status).toBe(200);
    expect((assigned.body as { status: string }).status).toBe('assigned');

    // scheduling requires scheduled_start set first
    const early = await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: admin, body: { to: 'scheduled' } });
    expect(early.status).toBe(400);
    expect((early.body as { error: { code: string } }).error.code).toBe('schedule_required');

    const t0 = env.clock.now();
    const patched = await api(env, {
      method: 'PATCH', url: `/api/work-orders/${wo.id}`, session: admin,
      body: { scheduledStart: t0 + 3_600_000, scheduledEnd: t0 + 7_200_000, expectedVersion: 1 },
    });
    expect(patched.status).toBe(200);
    expect((await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: admin, body: { to: 'scheduled' } })).status).toBe(200);

    // engineer starts their own WO
    const started = await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: engineer, body: { to: 'in_progress' } });
    expect(started.status).toBe(200);

    // completion gating: outstanding checklist blocks
    const blocked = await api(env, {
      method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: engineer,
      body: { to: 'completed', completionNotes: 'Done.' },
    });
    expect(blocked.status).toBe(400);
    expect((blocked.body as { error: { code: string } }).error.code).toBe('checklist_incomplete');

    // completion notes required
    const items = ((await api(env, { method: 'GET', url: `/api/work-orders/${wo.id}`, session: admin })).body as { checklist: { id: string }[] }).checklist;
    for (const item of items) {
      await api(env, { method: 'PATCH', url: `/api/work-orders/${wo.id}/checklist/${item.id}`, session: engineer, body: { done: true } });
    }
    const noNotes = await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: engineer, body: { to: 'completed' } });
    expect(noNotes.status).toBe(400);
    expect((noNotes.body as { error: { code: string } }).error.code).toBe('completion_notes_required');

    const completed = await api(env, {
      method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: engineer,
      body: { to: 'completed', completionNotes: 'Element replaced, test run clean.' },
    });
    expect(completed.status).toBe(200);
    expect((completed.body as { status: string }).status).toBe('completed');

    // separation of duties: assignee cannot approve their own work
    const selfApprove = await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: engineer, body: { to: 'approved' } });
    expect(selfApprove.status).toBe(403);
    // supervisor (different user) approves
    const approved = await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: otherAdmin, body: { to: 'approved' } });
    expect(approved.status).toBe(200);
    expect((approved.body as { status: string }).status).toBe('approved');

    // status history captured every hop
    const detail = (await api(env, { method: 'GET', url: `/api/work-orders/${wo.id}`, session: admin })).body as {
      status_history: { from_status: string; to_status: string }[];
    };
    const hops = detail.status_history.map((h) => `${h.from_status}->${h.to_status}`);
    for (const h of ['draft->assigned', 'assigned->scheduled', 'scheduled->in_progress', 'in_progress->completed', 'completed->approved']) {
      expect(hops, `history has ${h}`).toContain(h);
    }
  });

  it('requires a reason to reject or cancel, and rejection returns WO to the board', async () => {
    const wo = (await createWo({ title: 'Reject/cancel probe' })).body as { id: string };
    await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/assign`, session: admin, body: { assigneeId: engineer.userId } });
    await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: engineer, body: { to: 'in_progress' } });

    const noReason = await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: otherAdmin, body: { to: 'cancelled' } });
    expect(noReason.status).toBe(400);
    expect((noReason.body as { error: { code: string } }).error.code).toBe('cancellation_reason_required');

    const cancelled = await api(env, {
      method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: otherAdmin,
      body: { to: 'cancelled', cancellationReason: 'Site visit no longer needed.' },
    });
    expect(cancelled.status).toBe(200);

    // rejection is a supervisor quality gate on completed work
    const wo2 = (await createWo({ title: 'Reject probe WO' })).body as { id: string };
    await api(env, { method: 'POST', url: `/api/work-orders/${wo2.id}/assign`, session: admin, body: { assigneeId: engineer.userId } });
    await api(env, { method: 'POST', url: `/api/work-orders/${wo2.id}/transitions`, session: engineer, body: { to: 'in_progress' } });
    const done = await api(env, {
      method: 'POST', url: `/api/work-orders/${wo2.id}/transitions`, session: engineer,
      body: { to: 'completed', completionNotes: 'All steps done.' },
    });
    expect(done.status).toBe(200);
    const rejected = await api(env, {
      method: 'POST', url: `/api/work-orders/${wo2.id}/transitions`, session: otherAdmin,
      body: { to: 'rejected', rejectionReason: 'Notes do not match site findings.' },
    });
    expect(rejected.status).toBe(200);
    // rejected WOs can be re-dispatched
    const reassign = await api(env, { method: 'POST', url: `/api/work-orders/${wo2.id}/transitions`, session: admin, body: { to: 'assigned', assigneeId: engineer.userId } });
    expect(reassign.status).toBe(200);
  });

  it('completing a WO consumes its reservations; cancelling releases them', async () => {
    // stock: 10 filters in WH1
    const wh = (await api(env, { method: 'POST', url: '/api/warehouses', session: admin, body: { name: 'WH1', code: 'WH1' } })).body as { id: string };
    const pr = (await api(env, { method: 'POST', url: '/api/products', session: admin, body: { sku: 'FLT-1', name: 'Fuel filter' } })).body as { id: string };
    await api(env, {
      method: 'POST', url: '/api/stock/receipts', session: admin,
      body: { warehouseId: wh.id, productId: pr.id, qty: 10 }, headers: { 'idempotency-key': 'r1' },
    });

    const wo = (await createWo({ title: 'Consume probe WO' })).body as { id: string };
    await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/assign`, session: admin, body: { assigneeId: engineer.userId } });
    const reserved = await api(env, {
      method: 'POST', url: `/api/work-orders/${wo.id}/reservations`, session: admin,
      body: { lines: [{ warehouseId: wh.id, productId: pr.id, qty: 4 }] },
      headers: { 'idempotency-key': 'res1' },
    });
    expect(reserved.status).toBe(201);
    const stock = () => env.db.get(
      'SELECT on_hand, reserved FROM stock_levels WHERE warehouse_id = ? AND product_id = ?', wh.id, pr.id) as { on_hand: number; reserved: number };
    expect(stock()).toMatchObject({ on_hand: 10, reserved: 4 });

    await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: engineer, body: { to: 'in_progress' } });
    const items = ((await api(env, { method: 'GET', url: `/api/work-orders/${wo.id}`, session: admin })).body as { checklist: { id: string }[] }).checklist;
    void items; // no checklist on this WO
    await api(env, {
      method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: engineer,
      body: { to: 'completed', completionNotes: 'Filters swapped.' },
    });
    // reservation consumed: on_hand 10 → 6 (consumed), reserved back to 0
    expect(stock()).toMatchObject({ on_hand: 6, reserved: 0 });
    const res = env.db.get('SELECT status FROM inventory_reservations WHERE work_order_id = ?', wo.id) as { status: string };
    expect(res.status).toBe('consumed');

    // cancellation path: reserve on another WO then cancel → stock restored
    const wo2 = (await createWo({ title: 'Release probe WO' })).body as { id: string };
    await api(env, {
      method: 'POST', url: `/api/work-orders/${wo2.id}/reservations`, session: admin,
      body: { lines: [{ warehouseId: wh.id, productId: pr.id, qty: 3 }] },
      headers: { 'idempotency-key': 'res2' },
    });
    expect(stock()).toMatchObject({ on_hand: 6, reserved: 3 });
    await api(env, {
      method: 'POST', url: `/api/work-orders/${wo2.id}/transitions`, session: admin,
      body: { to: 'cancelled', cancellationReason: 'Duplicate of another job.' },
    });
    expect(stock()).toMatchObject({ on_hand: 6, reserved: 0 });
  });

  it('rejects completing a WO whose reservations cannot be honored is unnecessary — but over-reserving is blocked', async () => {
    const wh = (await api(env, { method: 'POST', url: '/api/warehouses', session: admin, body: { name: 'WH1', code: 'WH1' } })).body as { id: string };
    const pr = (await api(env, { method: 'POST', url: '/api/products', session: admin, body: { sku: 'OIL-1', name: 'Oil' } })).body as { id: string };
    await api(env, {
      method: 'POST', url: '/api/stock/receipts', session: admin,
      body: { warehouseId: wh.id, productId: pr.id, qty: 2 }, headers: { 'idempotency-key': 'r1' },
    });
    const wo = (await createWo({ title: 'Over-reserve probe' })).body as { id: string };
    const over = await api(env, {
      method: 'POST', url: `/api/work-orders/${wo.id}/reservations`, session: admin,
      body: { lines: [{ warehouseId: wh.id, productId: pr.id, qty: 5 }] },
      headers: { 'idempotency-key': 'res1' },
    });
    expect(over.status).toBe(409);
  });

  it('returns explainable engineer recommendations with factor breakdowns', async () => {
    // 'diesel' skill exists (beforeEach); give it to the engineer
    const granted = await api(env, {
      method: 'PUT', url: `/api/admin/users/${engineer.userId}/skills`, session: admin,
      body: { skills: [{ name: 'diesel', level: 4 }] },
    });
    expect(granted.status).toBe(200);
    const wo = (await createWo({ title: 'Recommendation probe', requiredSkills: ['diesel'] })).body as { id: string };
    const recs = (await api(env, { method: 'GET', url: `/api/work-orders/${wo.id}/recommendations`, session: admin })).body as {
      recommendations: { userId: string; score: number; factors: { name: string; detail: string }[] }[];
    };
    expect(recs.recommendations.length).toBeGreaterThan(0);
    const top = recs.recommendations[0]!;
    expect(top.userId).toBe(engineer.userId);
    const names = top.factors.map((f) => f.name);
    // explainability: skills and workload factors present with human-readable details
    expect(names).toContain('skills');
    expect(top.factors.every((f) => typeof f.detail === 'string' && f.detail.length > 0)).toBe(true);

    // engineers cannot read recommendations (assignment permission)
    const denied = await api(env, { method: 'GET', url: `/api/work-orders/${wo.id}/recommendations`, session: engineer });
    expect(denied.status).toBe(403);
  });

  it('locks the checklist once the WO reaches a terminal status', async () => {
    const wo = (await createWo({ title: 'Checklist lock probe', checklist: ['Step one'] })).body as { id: string };
    await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/assign`, session: admin, body: { assigneeId: engineer.userId } });
    await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: engineer, body: { to: 'in_progress' } });
    const items = ((await api(env, { method: 'GET', url: `/api/work-orders/${wo.id}`, session: admin })).body as { checklist: { id: string }[] }).checklist;
    for (const item of items) {
      await api(env, { method: 'PATCH', url: `/api/work-orders/${wo.id}/checklist/${item.id}`, session: engineer, body: { done: true } });
    }
    const completed = await api(env, {
      method: 'POST', url: `/api/work-orders/${wo.id}/transitions`, session: engineer,
      body: { to: 'completed', completionNotes: 'Done.' },
    });
    expect(completed.status).toBe(200);
    // checklist writes need workorders:write (admins/dispatch), and terminal WOs reject them
    const locked = await api(env, { method: 'POST', url: `/api/work-orders/${wo.id}/checklist`, session: admin, body: { label: 'Too late' } });
    expect(locked.status).toBe(409);
    expect((locked.body as { error: { code: string } }).error.code).toBe('wo_terminal');
  });

  it('engineers see only their own work orders in the list', async () => {
    const mine = (await createWo({ title: 'Mine WO', assigneeId: engineer.userId })).body as { id: string };
    await createWo({ title: 'Theirs WO', assigneeId: otherAdmin.userId });
    const list = (await api(env, { method: 'GET', url: '/api/work-orders', session: engineer })).body as { rows: { id: string }[] };
    expect(list.rows.map((r) => r.id)).toEqual([mine.id]);
  });
});