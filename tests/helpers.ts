import type { FastifyInstance } from 'fastify';
import { Db, openDb } from '../src/db.ts';
import { ManualClock, systemClock, type Clock } from '../src/clock.ts';
import { buildApp } from '../src/app.ts';
import { loadConfig, type Config } from '../src/config.ts';
import type { Deps } from '../src/http.ts';
import { registerJobHandlers } from '../src/jobs/workers.ts';
import { JobRunner } from '../src/jobs/runner.ts';

export interface TestEnv {
  app: FastifyInstance;
  db: Db;
  clock: ManualClock;
  deps: Deps;
  config: Config;
  runner: JobRunner;
  /** Register a user+org directly in the DB (bypasses HTTP) and return creds. */
  createUser(email: string, password: string, opts?: { name?: string; role?: string; orgId?: string; orgName?: string; orgSlug?: string }): Promise<{ userId: string; orgId: string; email: string; password: string }>;
  login(email: string, password: string): Promise<Session>;
  close(): Promise<void>;
}

export interface Session {
  cookie: string;
  csrf: string;
  userId: string;
  orgId: string;
  role: string;
}

export async function createTestEnv(opts: { clock?: Clock; dbPath?: string } = {}): Promise<TestEnv> {
  const clock = (opts.clock as ManualClock) ?? new ManualClock();
  const db = opts.dbPath ? openDb(opts.dbPath) : new Db(':memory:');
  if (!opts.dbPath) db.migrate();
  const config = loadConfig({ dbPath: opts.dbPath ?? ':memory:', clientDist: '/nonexistent' });
  const deps: Deps = { db, clock, config };
  const app = await buildApp(deps);
  await app.ready();
  const runner = new JobRunner(db, clock, { handlers: registerJobHandlers(), pollMs: 10_000, recoverOnStart: false });

  const { hashPassword } = await import('../src/security.ts');
  const { newId } = await import('../src/ids.ts');

  const createUser: TestEnv['createUser'] = async (email, password, o = {}) => {
    const orgId = o.orgId ?? newId('org');
    const userId = newId('usr');
    const now = clock.now();
    if (!o.orgId) {
      db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)',
        orgId, o.orgName ?? `Org ${orgId}`, o.orgSlug ?? `org-${orgId.slice(-6)}`, now);
    }
    const hash = await hashPassword(password);
    db.run('INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
      userId, email, o.name ?? `User ${email}`, hash, now);
    db.run('INSERT INTO memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      orgId, userId, o.role ?? 'admin', now);
    return { userId, orgId, email, password };
  };

  const login = async (email: string, password: string): Promise<Session> => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
    if (res.statusCode !== 200) {
      throw new Error(`login failed for ${email}: ${res.statusCode} ${res.body}`);
    }
    const body = res.json() as { csrfToken: string; user: { id: string }; org: { id: string }; role: string };
    const setCookie = res.headers['set-cookie'];
    const raw = String((Array.isArray(setCookie) ? setCookie[0] : setCookie) ?? '');
    const cookie = raw.split(';')[0] ?? '';
    return { cookie, csrf: body.csrfToken, userId: body.user.id, orgId: body.org.id, role: body.role };
  };

  const close = async () => {
    runner.stop();
    await app.close();
    db.close();
  };

  return { app, db, clock, deps, config, runner, createUser, login, close };
}

export interface ApiCallOpts {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  session?: Session;
  body?: unknown;
  headers?: Record<string, string>;
}

/** Authenticated API call with automatic CSRF header on mutations.
 *  Explicit opts.headers win over the automatic ones (for CSRF-tamper tests). */
export async function api(env: TestEnv, opts: ApiCallOpts) {
  const headers: Record<string, string> = {};
  if (opts.session) headers.cookie = opts.session.cookie;
  if (opts.session && opts.method !== 'GET') headers['x-csrf-token'] = opts.session.csrf;
  Object.assign(headers, opts.headers ?? {});
  const res = await env.app.inject({
    method: opts.method,
    url: opts.url,
    headers,
    ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
  });
  let json: unknown = null;
  try {
    json = res.json();
  } catch {
    json = res.body;
  }
  return { status: res.statusCode, body: json, headers: res.headers };
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export { systemClock };