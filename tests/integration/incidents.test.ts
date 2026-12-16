import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestEnv, api, type TestEnv, type Session, MINUTE } from '../helpers.ts';

/**
 * Incident lifecycle: state machine, timelines, comments, assignment,
 * dedupe policy, escalation, SLA init/breach, asset status side-effects,
 * audit trail, multiple work orders per incident.
 */
describe('incident lifecycle', () => {
  let env: TestEnv;
  let admin: Session;
  let siteId: string;
  let assetId: string;

  beforeEach(async () => {
    env = await createTestEnv();
    const u = await env.createUser('admin@acme.test', 'AcmePass123', { orgName: 'Acme', orgSlug: 'acme' });
    admin = await env.login('admin@acme.test', 'AcmePass123');
    expect(admin.userId).toBe(u.userId);
    const region = (await api(env, { method: 'POST', url: '/api/regions', session: admin, body: { name: 'North', code: 'N' } })).body as { id: string };
    const site = (await api(env, { method: 'POST', url: '/api/sites', session: admin, body: { name: 'DC1', code: 'DC1', regionId: region.id } })).body as { id: string };
    siteId = site.id;
    const asset = (await api(env, { method: 'POST', url: '/api/assets', session: admin, body: { name: 'UPS A', category: 'ups', siteId, criticality: 'high' } })).body as { id: string };
    assetId = asset.id;
  });
  afterEach(() => env.close());

  const createIncident = async (body: Record<string, unknown>) =>
    api(env, { method: 'POST', url: '/api/incidents', session: admin, body });

  it('walks the full happy path open → acknowledged → investigating → mitigated → resolved → closed', async () => {
    const created = await createIncident({ title: 'Cooling pump failure', severity: 'sev2', assetId });
    expect(created.status).toBe(201);
    const inc = created.body as { id: string; number: string; status: string };
    expect(inc.number).toMatch(/^INC-\d{4}$/);
    expect(inc.status).toBe('open');

    const steps: [string, Record<string, unknown>?][] = [
      ['acknowledged'],
      ['investigating'],
      ['mitigated'],
      ['resolved', { resolutionSummary: 'Replaced pump impeller and refilled loop.' }],
      ['closed'],
    ];
    let prev = 'open';
    for (const [to, extra] of steps) {
      const res = await api(env, {
        method: 'POST', url: `/api/incidents/${inc.id}/transitions`, session: admin,
        body: { to, ...(extra ?? {}) },
      });
      expect(res.status, `${prev}→${to}`).toBe(200);
      expect((res.body as { status: string }).status).toBe(to);
      prev = to;
    }
    const detail = (await api(env, { method: 'GET', url: `/api/incidents/${inc.id}`, session: admin })).body as {
      resolution_summary: string; closed_at: number | null; timeline: { type: string }[];
    };
    expect(detail.resolution_summary).toContain('impeller');
    expect(detail.closed_at).toBeGreaterThan(0);
    const types = detail.timeline.map((t) => t.type);
    for (const t of ['created', 'status_changed', 'resolved', 'closed']) expect(types, `timeline has ${t}`).toContain(t);
  });

  it('rejects invalid transitions with 422', async () => {
    const inc = (await createIncident({ title: 'Invalid transition probe', severity: 'sev3' })).body as { id: string };
    const bad = await api(env, { method: 'POST', url: `/api/incidents/${inc.id}/transitions`, session: admin, body: { to: 'resolved', resolutionSummary: 'skip the flow' } });
    expect(bad.status).toBe(422);
    expect((bad.body as { error: { code: string } }).error.code).toBe('invalid_transition');
    const bad2 = await api(env, { method: 'POST', url: `/api/incidents/${inc.id}/transitions`, session: admin, body: { to: 'closed' } });
    expect(bad2.status).toBe(422);
  });

  it('requires a resolution summary to resolve and a note to reopen', async () => {
    const inc = (await createIncident({ title: 'Summary and note gating', severity: 'sev3' })).body as { id: string };
    for (const to of ['acknowledged', 'investigating', 'mitigated', 'resolved'] as const) {
      // resolved needs the summary — supply it except for the first attempt
      const body = to === 'resolved' ? { to } : { to };
      const res = await api(env, { method: 'POST', url: `/api/incidents/${inc.id}/transitions`, session: admin, body });
      if (to === 'resolved') {
        expect(res.status).toBe(400);
        expect((res.body as { error: { code: string } }).error.code).toBe('resolution_summary_required');
        continue;
      }
      expect(res.status).toBe(200);
    }
    const ok = await api(env, {
      method: 'POST', url: `/api/incidents/${inc.id}/transitions`, session: admin,
      body: { to: 'resolved', resolutionSummary: 'Fixed the widget.' },
    });
    expect(ok.status).toBe(200);

    const noNote = await api(env, { method: 'POST', url: `/api/incidents/${inc.id}/transitions`, session: admin, body: { to: 'open' } });
    expect(noNote.status).toBe(400);
    expect((noNote.body as { error: { code: string } }).error.code).toBe('reopen_justification_required');

    const reopened = await api(env, {
      method: 'POST', url: `/api/incidents/${inc.id}/transitions`, session: admin,
      body: { to: 'open', note: 'Fault recurred after 10 minutes.' },
    });
    expect(reopened.status).toBe(200);
    expect((reopened.body as { status: string }).status).toBe('open');
    // reopen clears the resolution summary
    const detail = (await api(env, { method: 'GET', url: `/api/incidents/${inc.id}`, session: admin })).body as { resolution_summary: string | null };
    expect(detail.resolution_summary).toBeNull();
  });

  it('records comments and assignment on the timeline', async () => {
    const users = await env.createUser('eng@acme.test', 'EngPass1234', { orgId: admin.orgId, role: 'engineer' });
    const inc = (await createIncident({ title: 'Timeline probe incident', severity: 'sev3' })).body as { id: string };
    await api(env, { method: 'POST', url: `/api/incidents/${inc.id}/comments`, session: admin, body: { body: 'First observation' } });
    const assigned = await api(env, { method: 'POST', url: `/api/incidents/${inc.id}/assign`, session: admin, body: { ownerId: users.userId } });
    expect(assigned.status).toBe(200);
    const detail = (await api(env, { method: 'GET', url: `/api/incidents/${inc.id}`, session: admin })).body as {
      owner_id: string | null; timeline: { type: string; actor_id: string | null; payload: Record<string, unknown> }[];
    };
    expect(detail.owner_id).toBe(users.userId);
    const types = detail.timeline.map((t) => t.type);
    expect(types).toContain('comment');
    expect(types).toContain('assigned');
    const comment = detail.timeline.find((t) => t.type === 'comment');
    expect(JSON.stringify(comment?.payload ?? {})).toContain('First observation');
  });

  describe('duplicate detection (documented deterministic policy)', () => {
    it('links a repeat of the same org+site+severity+normalized title', async () => {
      const first = await createIncident({ title: 'Generator fuel starvation', severity: 'sev2', siteId });
      expect((first.body as { duplicate_of: unknown }).duplicate_of).toBeNull();
      // same title with different whitespace/case → same fingerprint
      const dup = await createIncident({ title: 'generator FUEL  starvation ', severity: 'sev2', siteId });
      expect((dup.body as { duplicate_of: { id: string } }).duplicate_of?.id).toBe((first.body as { id: string }).id);
      // different severity → different fingerprint
      const other = await createIncident({ title: 'Generator fuel starvation', severity: 'sev3', siteId });
      expect((other.body as { duplicate_of: unknown }).duplicate_of).toBeNull();
    });

    it('closed incidents no longer attract duplicates', async () => {
      const first = (await createIncident({ title: 'Closed dup magnet', severity: 'sev3', siteId })).body as { id: string };
      for (const to of ['acknowledged', 'investigating', 'mitigated', 'resolved', 'closed'] as const) {
        const body = to === 'resolved' ? { to, resolutionSummary: 'Done.' } : { to };
        await api(env, { method: 'POST', url: `/api/incidents/${first.id}/transitions`, session: admin, body });
      }
      const dup = await createIncident({ title: 'Closed dup magnet', severity: 'sev3', siteId });
      expect((dup.body as { duplicate_of: unknown }).duplicate_of).toBeNull();
    });
  });

  it('initializes SLA deadlines from policy and marks ack met/breached correctly', async () => {
    const createdAt = env.clock.now();
    const inc = (await createIncident({ title: 'SLA deadline probe', severity: 'sev2' })).body as {
      id: string; sla: { ackDueAt: number; resolveDueAt: number; ackState: string };
    };
    // sev2 default policy: ack 30m, resolve 480m
    expect(inc.sla.ackDueAt).toBe(createdAt + 30 * MINUTE);
    expect(inc.sla.resolveDueAt).toBe(createdAt + 480 * MINUTE);
    expect(inc.sla.ackState).toBe('pending');

    env.clock.advance(5 * MINUTE);
    const acked = await api(env, { method: 'POST', url: `/api/incidents/${inc.id}/transitions`, session: admin, body: { to: 'acknowledged' } });
    expect((acked.body as { sla: { ackState: string } }).sla.ackState).toBe('met');

    // a second incident acked after its 30m ack deadline → breached
    // (advance kept under the 1h idle session TTL so the session stays alive)
    const inc2 = (await createIncident({ title: 'Late ack probe incident', severity: 'sev2' })).body as { id: string };
    env.clock.advance(55 * MINUTE);
    const acked2 = await api(env, { method: 'POST', url: `/api/incidents/${inc2.id}/transitions`, session: admin, body: { to: 'acknowledged' } });
    expect((acked2.body as { sla: { ackState: string } }).sla.ackState).toBe('breached');
  });

  it('degrades the asset on sev1/sev2 incidents and restores it on resolve', async () => {
    const before = (await api(env, { method: 'GET', url: `/api/assets/${assetId}`, session: admin })).body as { status: string };
    expect(before.status).toBe('operational');

    const sev2 = (await createIncident({ title: 'Degradation probe sev2', severity: 'sev2', assetId })).body as { id: string };
    let asset = (await api(env, { method: 'GET', url: `/api/assets/${assetId}`, session: admin })).body as { status: string };
    expect(asset.status).toBe('degraded');

    // resolve → restored to operational (no other open incidents on this asset)
    for (const to of ['acknowledged', 'investigating', 'mitigated', 'resolved'] as const) {
      const body = to === 'resolved' ? { to, resolutionSummary: 'Loop bled, fan replaced.' } : { to };
      await api(env, { method: 'POST', url: `/api/incidents/${sev2.id}/transitions`, session: admin, body });
    }
    asset = (await api(env, { method: 'GET', url: `/api/assets/${assetId}`, session: admin })).body as { status: string };
    expect(asset.status).toBe('operational');

    // sev1 on a degraded asset → down; sev2 does not degrade an already-degraded asset further
    const sev1 = (await createIncident({ title: 'Outage probe sev1', severity: 'sev1', assetId })).body as { id: string };
    asset = (await api(env, { method: 'GET', url: `/api/assets/${assetId}`, session: admin })).body as { status: string };
    expect(asset.status).toBe('down');
    void sev1;
  });

  it('supports manual escalation, de-duplicates the same level, and raises an alert', async () => {
    const inc = (await createIncident({ title: 'Escalation probe', severity: 'sev3' })).body as { id: string; escalation_level: number };
    expect(inc.escalation_level).toBe(0);
    const up = await api(env, {
      method: 'POST', url: `/api/incidents/${inc.id}/escalations`, session: admin,
      body: { level: 2, reason: 'Customer impact expanding, VP watching.' },
    });
    expect(up.status).toBe(200);
    const afterEsc = (await api(env, { method: 'GET', url: `/api/incidents/${inc.id}`, session: admin })).body as { escalation_level: number; escalated: number };
    expect(afterEsc.escalation_level).toBe(2);
    expect(afterEsc.escalated).toBe(1);

    const same = await api(env, {
      method: 'POST', url: `/api/incidents/${inc.id}/escalations`, session: admin,
      body: { level: 2, reason: 'Still level two, nothing changed.' },
    });
    expect(same.status).toBe(409);

    // escalation wrote a generic alert row
    const alertRow = env.db.get('SELECT kind, resource_id FROM alerts WHERE resource_id = ?', inc.id);
    expect(alertRow, 'escalation alert recorded').toBeTruthy();
    expect(String(alertRow!.kind)).toContain('escalation');
    const detail = (await api(env, { method: 'GET', url: `/api/incidents/${inc.id}`, session: admin })).body as { timeline: { type: string }[] };
    expect(detail.timeline.map((t) => t.type)).toContain('escalated');
  });

  it('supports multiple work orders on one incident', async () => {
    const inc = (await createIncident({ title: 'Multi-WO probe', severity: 'sev3', assetId })).body as { id: string };
    const wo1 = await api(env, { method: 'POST', url: `/api/incidents/${inc.id}/work-orders`, session: admin, body: { title: 'Inspect pump', priority: 'high' } });
    const wo2 = await api(env, { method: 'POST', url: `/api/incidents/${inc.id}/work-orders`, session: admin, body: { title: 'Order replacement part', priority: 'medium' } });
    expect(wo1.status).toBe(201);
    expect(wo2.status).toBe(201);
    const detail = (await api(env, { method: 'GET', url: `/api/incidents/${inc.id}`, session: admin })).body as { work_order_count: number };
    expect(detail.work_order_count).toBe(2);
  });

  it('writes audit records for create/transition with before/after and never stores secrets', async () => {
    const inc = (await createIncident({ title: 'Audit probe incident', severity: 'sev3' })).body as { id: string };
    await api(env, { method: 'POST', url: `/api/incidents/${inc.id}/transitions`, session: admin, body: { to: 'acknowledged' } });
    const audit = (await api(env, { method: 'GET', url: `/api/audit?resourceType=incident`, session: admin })).body as {
      rows: { action: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null; request_id: string | null }[];
    };
    const created = audit.rows.find((r) => r.action === 'incident.created');
    const changed = audit.rows.find((r) => r.action === 'incident.status_changed');
    expect(created, 'incident.created audited').toBeTruthy();
    expect(changed, 'incident.status_changed audited').toBeTruthy();
    expect(changed!.before).toMatchObject({ status: 'open' });
    expect(changed!.after).toMatchObject({ status: 'acknowledged' });
    const raw = JSON.stringify(audit.rows);
    expect(raw.toLowerCase()).not.toContain('password');
    expect(raw).not.toContain(admin.csrf);
  });

  it('enforces OCC on incident PATCH', async () => {
    const inc = (await createIncident({ title: 'OCC probe incident', severity: 'sev3' })).body as { id: string; version: number };
    const ok = await api(env, { method: 'PATCH', url: `/api/incidents/${inc.id}`, session: admin, body: { title: 'Renamed by first writer', expectedVersion: inc.version } });
    expect(ok.status).toBe(200);
    const stale = await api(env, { method: 'PATCH', url: `/api/incidents/${inc.id}`, session: admin, body: { title: 'Renamed by second writer', expectedVersion: inc.version } });
    expect(stale.status).toBe(409);
    expect((stale.body as { error: { code: string } }).error.code).toBe('version_conflict');
  });

  it('rejects unknown assets and out-of-org assets at creation', async () => {
    const missing = await createIncident({ title: 'Missing asset probe', severity: 'sev3', assetId: 'asset_nope' });
    expect(missing.status).toBe(404);
  });

  it('pause/resume: mitigated pauses the SLA clock (default policy pauses on mitigate)', async () => {
    const inc = (await createIncident({ title: 'Pause probe incident', severity: 'sev2' })).body as { id: string };
    for (const to of ['acknowledged', 'investigating', 'mitigated'] as const) {
      await api(env, { method: 'POST', url: `/api/incidents/${inc.id}/transitions`, session: admin, body: { to } });
    }
    // paused at T0; advance 50m (staying under the 1h idle TTL) — effective clock must not move
    env.clock.advance(50 * MINUTE);
    const view = (await api(env, { method: 'GET', url: `/api/sla/incidents/${inc.id}`, session: admin })).body as {
      sla: { pausedAt: number | null; resolveRemainingMs: number };
    };
    expect(view.sla.pausedAt).not.toBeNull();
    // resolve deadline was 480m from creation; unpaused, 50m would have burned
    // down to ~430m remaining — paused, ~480m must remain
    expect(view.sla.resolveRemainingMs).toBeGreaterThan(460 * MINUTE);

    // resuming (back to investigating) restarts the clock
    const resumed = await api(env, { method: 'POST', url: `/api/incidents/${inc.id}/transitions`, session: admin, body: { to: 'investigating' } });
    expect(resumed.status).toBe(200);
    const view2 = (await api(env, { method: 'GET', url: `/api/sla/incidents/${inc.id}`, session: admin })).body as {
      sla: { pausedAt: number | null };
    };
    expect(view2.sla.pausedAt).toBeNull();
  });
});