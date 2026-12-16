import '@fastify/cookie'; // type augmentation for reply.setCookie
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../http.ts';
import { requireAuth, requireWrite } from '../http.ts';
import { parse } from '../validate.ts';
import { hashPassword, verifyPassword, plausibleEmail } from '../security.ts';
import { createSession, revokeSession, revokeAllUserSessions, SESSION_COOKIE } from '../sessions.ts';
import { recordAudit } from '../audit.ts';
import { checkLoginRate, recordLoginAttempt } from '../ratelimit.ts';
import { unauthorized, conflict, notFound } from '../errors.ts';
import { newId } from '../ids.ts';
import { rolePermissions, can, type Permission } from '../rbac.ts';

const loginSchema = z
  .object({
    email: z.string().min(3).max(254),
    password: z.string().min(1).max(200),
  })
  .strict();

const registerSchema = z
  .object({
    orgName: z.string().min(2).max(120),
    orgSlug: z
      .string()
      .min(2)
      .max(60)
      .regex(/^[a-z0-9-]+$/, 'slug must be lowercase letters, digits, hyphens'),
    name: z.string().min(2).max(120),
    email: z.string().min(3).max(254),
    password: z
      .string()
      .min(10)
      .max(200)
      .refine((p) => /[a-zA-Z]/.test(p) && /[0-9]/.test(p), 'password must contain letters and digits'),
  })
  .strict();

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(200),
    newPassword: z
      .string()
      .min(10)
      .max(200)
      .refine((p) => /[a-zA-Z]/.test(p) && /[0-9]/.test(p), 'password must contain letters and digits'),
  })
  .strict();

const switchOrgSchema = z.object({ orgId: z.string().min(1).max(64) }).strict();

function setSessionCookie(reply: FastifyReply, token: string, expiresAt: number, config: Deps['config']) {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    path: '/',
    expires: new Date(expiresAt),
  });
}

export function authRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, clock, config } = deps;

  app.post('/api/auth/login', async (req, reply) => {
    const body = parse(loginSchema, req.body);
    const email = body.email.trim().toLowerCase();
    const ip = req.ip;

    checkLoginRate(db, clock, email, ip, config.loginRateLimit.windowMs, config.loginRateLimit.max);

    const user = db.get('SELECT id, email, name, password_hash, disabled FROM users WHERE email = ?', email);
    const ok = user && Number(user.disabled) === 0 && (await verifyPassword(body.password, String(user.password_hash)));
    recordLoginAttempt(db, clock, email, ip, Boolean(ok));

    if (!user || !ok) {
      // Uniform message: never reveal whether the email exists.
      throw unauthorized('Invalid email or password');
    }
    const membership = db.get('SELECT m.role, o.id AS org_id, o.name AS org_name FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE m.user_id = ?', user.id);
    if (!membership) {
      throw unauthorized('Invalid email or password');
    }

    const { token, session } = createSession(db, {
      userId: String(user.id),
      orgId: String(membership.org_id),
      clock,
      sessionTtlMs: config.sessionTtlMs,
    });
    setSessionCookie(reply, token, session.expiresAt, config);

    recordAudit(db, {
      orgId: String(membership.org_id),
      actorId: String(user.id),
      actorLabel: String(user.email),
      action: 'auth.login',
      resourceType: 'session',
      resourceId: session.id,
      after: { org: membership.org_name, role: membership.role },
      requestId: req.id,
      ip,
      createdAt: clock.now(),
    });

    return {
      user: { id: user.id, email: user.email, name: user.name },
      org: { id: membership.org_id, name: membership.org_name },
      role: membership.role,
      permissions: rolePermissions(membership.role as never),
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
    };
  });

  app.post('/api/auth/register', async (req, reply) => {
    const body = parse(registerSchema, req.body);
    if (!plausibleEmail(body.email)) throw unauthorized('Invalid email address');
    const email = body.email.trim().toLowerCase();

    if (db.get('SELECT 1 AS x FROM users WHERE email = ?', email)) {
      throw conflict('An account with this email already exists', 'email_taken');
    }
    if (db.get('SELECT 1 AS x FROM organizations WHERE slug = ?', body.orgSlug)) {
      throw conflict('An organization with this slug already exists', 'slug_taken');
    }

    const passwordHash = await hashPassword(body.password);
    const now = clock.now();
    const orgId = newId('org');
    const userId = newId('usr');

    db.tx(() => {
      db.run(
        'INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)',
        orgId, body.orgName.trim(), body.orgSlug, now,
      );
      db.run(
        'INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
        userId, email, body.name.trim(), passwordHash, now,
      );
      db.run(
        'INSERT INTO memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
        orgId, userId, 'admin', now,
      );
    });

    const { token, session } = createSession(db, { userId, orgId, clock, sessionTtlMs: config.sessionTtlMs });
    setSessionCookie(reply, token, session.expiresAt, config);
    recordAudit(db, {
      orgId,
      actorId: userId,
      actorLabel: email,
      action: 'org.registered',
      resourceType: 'organization',
      resourceId: orgId,
      after: { name: body.orgName, slug: body.orgSlug },
      requestId: req.id,
      ip: req.ip,
      createdAt: now,
    });

    return reply.code(201).send({
      user: { id: userId, email, name: body.name },
      org: { id: orgId, name: body.orgName },
      role: 'admin',
      permissions: rolePermissions('admin'),
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
    });
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const ctx = requireAuth(req, deps);
    revokeSession(db, ctx.sessionId, clock);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    recordAudit(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      actorLabel: ctx.userEmail,
      action: 'auth.logout',
      resourceType: 'session',
      resourceId: ctx.sessionId,
      requestId: ctx.requestId,
      ip: ctx.ip,
      createdAt: clock.now(),
    });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const ctx = requireAuth(req, deps);
    return {
      user: { id: ctx.userId, email: ctx.userEmail, name: ctx.userName },
      org: { id: ctx.orgId, name: ctx.orgName },
      role: ctx.role,
      permissions: rolePermissions(ctx.role),
      csrfToken: ctx.csrfToken,
    };
  });

  app.post('/api/auth/switch-org', async (req, reply) => {
    const ctx = requireAuth(req, deps);
    const body = parse(switchOrgSchema, req.body);
    const membership = db.get(
      'SELECT m.role, o.name AS org_name FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE m.org_id = ? AND m.user_id = ?',
      body.orgId, ctx.userId,
    );
    if (!membership) throw notFound('You are not a member of that organization');
    revokeSession(db, ctx.sessionId, clock);
    const { token, session } = createSession(db, {
      userId: ctx.userId,
      orgId: body.orgId,
      clock,
      sessionTtlMs: config.sessionTtlMs,
    });
    setSessionCookie(reply, token, session.expiresAt, config);
    return {
      org: { id: body.orgId, name: membership.org_name },
      role: membership.role,
      permissions: rolePermissions(membership.role as never),
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
    };
  });

  app.put('/api/auth/password', async (req) => {
    const ctx = requireWrite(req, deps, 'org:read');
    const body = parse(changePasswordSchema, req.body);
    const row = db.get('SELECT password_hash FROM users WHERE id = ?', ctx.userId);
    if (!row) throw notFound('User not found');
    if (!(await verifyPassword(body.currentPassword, String(row.password_hash)))) {
      throw unauthorized('Current password is incorrect');
    }
    const newHash = await hashPassword(body.newPassword);
    db.tx(() => {
      db.run('UPDATE users SET password_hash = ? WHERE id = ?', newHash, ctx.userId);
      // Keep the current session; revoke every other one.
      revokeAllUserSessions(db, ctx.userId, clock);
      db.run('DELETE FROM sessions WHERE id = ? AND revoked_at IS NOT NULL', ctx.sessionId);
    });
    recordAudit(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      actorLabel: ctx.userEmail,
      action: 'auth.password_changed',
      resourceType: 'user',
      resourceId: ctx.userId,
      requestId: ctx.requestId,
      ip: ctx.ip,
      createdAt: clock.now(),
    });
    return { ok: true };
  });

  // Expose permission checks for the frontend (informational only — the
  // server enforces on every request).
  app.get('/api/auth/permissions', async (req) => {
    const ctx = requireAuth(req, deps);
    const perms: Permission[] = rolePermissions(ctx.role);
    return { role: ctx.role, permissions: perms, can: (p: string) => can(ctx.role, p as Permission) };
  });
}