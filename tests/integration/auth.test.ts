import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestEnv, api, MINUTE, type TestEnv, type Session } from '../helpers.ts';

describe('authentication', () => {
  let env: TestEnv;
  let session: Session;

  beforeEach(async () => {
    env = await createTestEnv();
    await env.createUser('admin@acme.test', 'AcmePass123', { orgName: 'Acme', orgSlug: 'acme' });
    session = await env.login('admin@acme.test', 'AcmePass123');
  });
  afterEach(() => env.close());

  it('registers a new organization with an admin', async () => {
    const res = await api(env, {
      method: 'POST', url: '/api/auth/register',
      body: { orgName: 'Globex', orgSlug: 'globex', name: 'Hal', email: 'hal@globex.test', password: 'GlobexPass1' },
    });
    expect(res.status).toBe(201);
    const body = res.body as { org: { name: string }; role: string };
    expect(body.org.name).toBe('Globex');
    expect(body.role).toBe('admin');
  });

  it('rejects duplicate email on register', async () => {
    const res = await api(env, {
      method: 'POST', url: '/api/auth/register',
      body: { orgName: 'Other', orgSlug: 'other', name: 'Other Admin', email: 'admin@acme.test', password: 'SomePass1234' },
    });
    expect(res.status).toBe(409);
  });

  it('rejects weak registration data', async () => {
    const res = await api(env, {
      method: 'POST', url: '/api/auth/register',
      body: { orgName: 'X', orgSlug: 'BAD SLUG', name: '', email: 'not-email', password: 'short' },
    });
    expect(res.status).toBe(400);
    const body = res.body as { error: { details: { field: string }[] } };
    expect(body.error.details!.length).toBeGreaterThan(0);
  });

  it('rejects mass-assignment fields on register', async () => {
    const res = await api(env, {
      method: 'POST', url: '/api/auth/register',
      body: { orgName: 'Y', orgSlug: 'why', name: 'Y', email: 'y@y.test', password: 'Password123', role: 'superadmin' },
    });
    expect(res.status).toBe(400);
  });

  it('logs in, gets session, and reads /me', async () => {
    const me = await api(env, { method: 'GET', url: '/api/auth/me', session });
    expect(me.status).toBe(200);
    const body = me.body as { user: { email: string }; org: { name: string }; role: string };
    expect(body.user.email).toBe('admin@acme.test');
    expect(body.org.name).toBe('Acme');
    expect(body.role).toBe('admin');
  });

  it('fails login with wrong password uniformly', async () => {
    const res = await api(env, { method: 'POST', url: '/api/auth/login', body: { email: 'admin@acme.test', password: 'WrongPass123' } });
    expect(res.status).toBe(401);
    expect((res.body as { error: { message: string } }).error.message).toBe('Invalid email or password');
  });

  it('fails login with unknown email using the same message', async () => {
    const res = await api(env, { method: 'POST', url: '/api/auth/login', body: { email: 'nobody@here.test', password: 'Whatever123' } });
    expect(res.status).toBe(401);
    expect((res.body as { error: { message: string } }).error.message).toBe('Invalid email or password');
  });

  it('logout invalidates the session', async () => {
    const out = await api(env, { method: 'POST', url: '/api/auth/logout', session });
    expect(out.status).toBe(200);
    const me = await api(env, { method: 'GET', url: '/api/auth/me', session });
    expect(me.status).toBe(401);
  });

  it('session cookie is httpOnly + SameSite', async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@acme.test', password: 'AcmePass123' } });
    const setCookie = String(res.headers['set-cookie']);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('atlas_session=');
    // raw token must not appear in any response body
    expect(JSON.stringify(res.json())).not.toContain(setCookie.split('=')[1]);
  });

  it('expired sessions are rejected (clock-driven, no waiting)', async () => {
    env.clock.advance(9 * 60 * 60 * 1000); // 9h > 8h TTL
    const me = await api(env, { method: 'GET', url: '/api/auth/me', session });
    expect(me.status).toBe(401);
  });

  it('idle-expired sessions are rejected', async () => {
    env.clock.advance(61 * MINUTE); // > 1h idle TTL
    const me = await api(env, { method: 'GET', url: '/api/auth/me', session });
    expect(me.status).toBe(401);
  });

  it('disabled users cannot log in', async () => {
    const creds = await env.createUser('temp@acme.test', 'TempPass123', { orgId: session.orgId, role: 'auditor' });
    env.db.run('UPDATE users SET disabled = 1 WHERE id = ?', creds.userId);
    const res = await api(env, { method: 'POST', url: '/api/auth/login', body: { email: 'temp@acme.test', password: 'TempPass123' } });
    expect(res.status).toBe(401);
  });

  it('rate limits repeated failed logins', async () => {
    // beforeEach already consumed 1 attempt (the successful login) for this ip.
    env.config.loginRateLimit.max = 3;
    const r1 = await api(env, { method: 'POST', url: '/api/auth/login', body: { email: 'victim@acme.test', password: 'Wrong1Pass123' } });
    expect(r1.status).toBe(401);
    const r2 = await api(env, { method: 'POST', url: '/api/auth/login', body: { email: 'victim@acme.test', password: 'Wrong2Pass123' } });
    expect(r2.status).toBe(401);
    // 4th attempt in the window exceeds the limit
    const limited = await api(env, { method: 'POST', url: '/api/auth/login', body: { email: 'victim@acme.test', password: 'Wrong3Pass123' } });
    expect(limited.status).toBe(429);
    // even a correct password is blocked while limited
    const blocked = await api(env, { method: 'POST', url: '/api/auth/login', body: { email: 'admin@acme.test', password: 'AcmePass123' } });
    expect(blocked.status).toBe(429);
  });

  it('changes password and revokes other sessions', async () => {
    const other = await env.login('admin@acme.test', 'AcmePass123'); // second session
    const res = await api(env, {
      method: 'PUT', url: '/api/auth/password', session,
      body: { currentPassword: 'AcmePass123', newPassword: 'NewAcmePass456' },
    });
    expect(res.status).toBe(200);
    // other session revoked
    const otherMe = await api(env, { method: 'GET', url: '/api/auth/me', session: other });
    expect(otherMe.status).toBe(401);
    // current session revoked too by revokeAll (it deletes the current row) — must re-login
    const me = await api(env, { method: 'GET', url: '/api/auth/me', session });
    expect(me.status).toBe(401);
    const relogin = await env.login('admin@acme.test', 'NewAcmePass456');
    expect(relogin.role).toBe('admin');
  });

  it('login attempts are recorded for audit but never store passwords', () => {
    const rows = env.db.all('SELECT email, ip, success FROM login_attempts');
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(String(r.email)).not.toContain('Pass');
    }
  });
});