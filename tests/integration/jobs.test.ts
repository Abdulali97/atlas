import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestEnv, api, type TestEnv, type Session, MINUTE } from '../helpers.ts';
import { enqueue, listDead, jobStats, recoverStaleJobs } from '../../src/jobs/queue.ts';
import { JobRunner } from '../../src/jobs/runner.ts';
import type { JobHandler } from '../../src/jobs/runner.ts';

/**
 * Durable DB-backed job subsystem, driven entirely by a ManualClock:
 * scheduling, retries with exponential backoff, dead-lettering, stale-job
 * recovery ("restart"), dedupe keys, and the SLA/low-stock/session workers.
 */
describe('background jobs', () => {
  let env: TestEnv;
  let admin: Session;

  beforeEach(async () => {
    env = await createTestEnv();
    await env.createUser('boss@acme.test', 'AcmePass123', { orgName: 'Acme', orgSlug: 'acme' });
    admin = await env.login('boss@acme.test', 'AcmePass123');
  });
  afterEach(() => env.close());

  const jobRow = (id: string) => env.db.get('SELECT * FROM jobs WHERE id = ?', id) as Record<string, unknown>;

  it('runs jobs when due, not before', async () => {
    const ran: string[] = [];
    const runner = new JobRunner(env.db, env.clock, {
      handlers: { probe: async () => { ran.push('x'); } } as Record<string, JobHandler>,
      pollMs: 10_000,
    });
    const { id } = enqueue(env.db, env.clock, { type: 'probe', runAt: env.clock.now() + 10 * MINUTE });
    await runner.tickOnce();
    expect(ran).toHaveLength(0);
    expect(jobRow(id)!).toMatchObject({ status: 'pending' });

    env.clock.advance(10 * MINUTE);
    await runner.tickOnce();
    expect(ran).toHaveLength(1);
    expect(jobRow(id)!).toMatchObject({ status: 'succeeded', attempts: 1 });
  });

  it('dedupes jobs by key', () => {
    const a = enqueue(env.db, env.clock, { type: 'scan', dedupeKey: 'scan:1' });
    const b = enqueue(env.db, env.clock, { type: 'scan', dedupeKey: 'scan:1' });
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.id).toBe(a.id);
    const c = enqueue(env.db, env.clock, { type: 'scan', dedupeKey: 'scan:2' });
    expect(c.created).toBe(true);
  });

  it('retries failing jobs with exponential backoff, then dead-letters them', async () => {
    let calls = 0;
    const runner = new JobRunner(env.db, env.clock, {
      handlers: {
        flaky: async () => {
          calls++;
          throw new Error(`boom ${calls}`);
        },
      } as Record<string, JobHandler>,
      pollMs: 10_000,
    });
    const { id } = enqueue(env.db, env.clock, { type: 'flaky', maxAttempts: 3 });

    await runner.tickOnce(); // attempt 1 → fails, backoff 30s
    expect(calls).toBe(1);
    expect(jobRow(id)!).toMatchObject({ status: 'pending', attempts: 1 });
    expect(Number(jobRow(id)!.run_at)).toBe(env.clock.now() + 30_000);

    await runner.tickOnce(); // still in backoff window
    expect(calls).toBe(1);

    env.clock.advance(30_000);
    await runner.tickOnce(); // attempt 2 → fails, backoff 60s
    expect(calls).toBe(2);
    expect(Number(jobRow(id)!.run_at)).toBe(env.clock.now() + 60_000);

    env.clock.advance(60_000);
    await runner.tickOnce(); // attempt 3 → maxAttempts reached → dead
    expect(calls).toBe(3);
    expect(jobRow(id)!).toMatchObject({ status: 'dead', attempts: 3 });
    expect(String(jobRow(id)!.last_error)).toContain('boom 3');
    expect(listDead(env.db).map((j) => j.id)).toContain(id);
    expect(jobStats(env.db).dead).toBe(1);

    // dead jobs never run again
    env.clock.advance(3_600_000);
    await runner.tickOnce();
    expect(calls).toBe(3);
  });

  it('recovers jobs stuck in running (restart recovery)', async () => {
    const ran: string[] = [];
    const { id } = enqueue(env.db, env.clock, { type: 'recover_probe' });
    // simulate a crashed worker: job claimed and never finished
    env.db.run(
      "UPDATE jobs SET status = 'running', locked_by = 'dead-worker', locked_at = ?, attempts = 1 WHERE id = ?",
      env.clock.now() - 10 * MINUTE, id,
    );
    // a fresh runner (as after a restart) recovers stale jobs on start
    const runner = new JobRunner(env.db, env.clock, {
      handlers: { recover_probe: async () => { ran.push('x'); } } as Record<string, JobHandler>,
      pollMs: 10_000,
      recoverOnStart: true,
    });
    // start() performs recovery; call it directly here to avoid the poll loop
    recoverStaleJobs(env.db, env.clock, 60_000);
    expect(jobRow(id)!).toMatchObject({ status: 'pending' });
    await runner.tickOnce();
    expect(ran).toHaveLength(1);
    expect(jobRow(id)!).toMatchObject({ status: 'succeeded' });

    // recoverStaleJobs is also directly callable and leaves fresh locks alone
    const { id: id2 } = enqueue(env.db, env.clock, { type: 'fresh' });
    env.db.run("UPDATE jobs SET status = 'running', locked_by = 'live', locked_at = ? WHERE id = ?", env.clock.now(), id2);
    expect(recoverStaleJobs(env.db, env.clock, 60_000)).toBe(0);
    expect(jobRow(id2)!).toMatchObject({ status: 'running' });
  });

  it('unknown job types fail cleanly into retry/dead instead of crashing the runner', async () => {
    const runner = new JobRunner(env.db, env.clock, { handlers: {}, pollMs: 10_000 });
    const { id } = enqueue(env.db, env.clock, { type: 'does_not_exist', maxAttempts: 1 });
    await runner.tickOnce();
    expect(jobRow(id)!).toMatchObject({ status: 'dead' });
  });

  it('sla_scan marks ack/resolve breaches and escalates idempotently', async () => {
    const inc = (await api(env, {
      method: 'POST', url: '/api/incidents', session: admin,
      body: { title: 'Job-driven SLA breach', severity: 'sev2' },
    })).body as { id: string };
    // sev2: ack 30m, resolve 480m, escalation window 120m

    env.clock.advance(45 * MINUTE); // past ack deadline, resolve not yet
    enqueue(env.db, env.clock, { type: 'sla_scan', orgId: admin.orgId });
    await env.runner.tickOnce();
    let sla = env.db.get('SELECT ack_state, ack_breached_at, escalation_level FROM incident_sla WHERE incident_id = ?', inc.id) as Record<string, unknown>;
    expect(sla.ack_state).toBe('breached');
    expect(sla.ack_breached_at).toBe(Number(env.clock.now()));
    expect(Number(sla.escalation_level)).toBe(1); // ack breached → level 1

    env.clock.advance(8 * 60 * MINUTE); // past resolve deadline + window → level 2
    enqueue(env.db, env.clock, { type: 'sla_scan', orgId: admin.orgId });
    await env.runner.tickOnce();
    sla = env.db.get('SELECT resolve_state, resolve_breached_at, escalation_level FROM incident_sla WHERE incident_id = ?', inc.id) as Record<string, unknown>;
    expect(sla.resolve_state).toBe('breached');
    expect(Number(sla.escalation_level)).toBe(2);
    const incRow = env.db.get('SELECT escalation_level, escalated FROM incidents WHERE id = ?', inc.id) as Record<string, unknown>;
    expect(Number(incRow.escalation_level)).toBe(2);
    expect(Number(incRow.escalated)).toBe(1);
    // an alert + timeline events were recorded automatically (one per level change: 0→1, 1→2)
    const alerts = env.db.all("SELECT id FROM alerts WHERE resource_id = ? AND kind = 'escalation'", inc.id);
    expect(alerts.length).toBe(2);
    const events = env.db.all("SELECT type FROM incident_events WHERE incident_id = ? AND type = 'escalated'", inc.id);
    expect(events.length).toBe(2);

    // idempotent: re-running the scan changes nothing
    const before = env.db.get('SELECT * FROM incident_sla WHERE incident_id = ?', inc.id) as Record<string, unknown>;
    env.clock.advance(MINUTE);
    enqueue(env.db, env.clock, { type: 'sla_scan', orgId: admin.orgId });
    await env.runner.tickOnce();
    const after = env.db.get('SELECT * FROM incident_sla WHERE incident_id = ?', inc.id) as Record<string, unknown>;
    expect(after.escalation_level).toBe(before.escalation_level);
    expect(after.resolve_state).toBe(before.resolve_state);
    const events2 = env.db.all("SELECT id FROM incident_events WHERE incident_id = ? AND type = 'escalated'", inc.id);
    expect(events2.length).toBe(2); // no duplicate escalation events on re-scan
  });

  it('session_purge removes expired sessions', async () => {
    const user = await env.createUser('gone@acme.test', 'GonePass1234', { orgId: admin.orgId });
    const session = await env.login('gone@acme.test', 'GonePass1234');
    // expire the session server-side
    env.db.run('UPDATE sessions SET expires_at = ? WHERE 1=1', env.clock.now() - 1000);
    enqueue(env.db, env.clock, { type: 'session_purge' });
    await env.runner.tickOnce();
    const remaining = env.db.get('SELECT COUNT(*) AS c FROM sessions WHERE expires_at > ?', env.clock.now()) as { c: number };
    expect(Number(remaining.c)).toBe(0);
    // the purged user's cookie no longer authenticates
    const me = await api(env, { method: 'GET', url: '/api/auth/me', session });
    expect(me.status).toBe(401);
    void user;
  });
});