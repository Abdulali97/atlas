import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../http.ts';
import { requirePerm, requireWrite } from '../http.ts';
import { parse, uuidish } from '../validate.ts';
import { notFound, conflict, badRequest, forbidden } from '../errors.ts';
import { newId } from '../ids.ts';
import { hashPassword } from '../security.ts';
import { revokeAllUserSessions } from '../sessions.ts';
import { ROLES } from '../rbac.ts';
import { recordAudit } from '../audit.ts';
import { audit, publishChange } from './helpers.ts';
import { jobStats, listDead } from '../jobs/queue.ts';
import { DEFAULT_POLICIES } from '../services/sla.ts';

const createUserSchema = z.object({
  email: z.string().email().max(254),
  name: z.string().min(2).max(120),
  password: z.string().min(10).max(200)
    .refine((p) => /[a-zA-Z]/.test(p) && /[0-9]/.test(p), 'password must contain letters and digits'),
  role: z.enum(ROLES),
  regionId: uuidish.nullish(),
}).strict();

const updateUserSchema = z.object({
  role: z.enum(ROLES).optional(),
  disabled: z.boolean().optional(),
  regionId: uuidish.nullish().optional(),
  name: z.string().min(2).max(120).optional(),
}).strict();

const skillSchema = z.object({ name: z.string().min(1).max(60) }).strict();
const userSkillsSchema = z.object({
  skills: z.array(z.object({ name: z.string().min(1).max(60), level: z.number().int().min(1).max(5) })).max(30),
}).strict();
const availabilitySchema = z.object({ weekdays: z.array(z.number().int().min(0).max(6)).max(7) }).strict();
const timeOffSchema = z.object({
  startAt: z.number().int().positive(),
  endAt: z.number().int().positive(),
  reason: z.string().max(500).optional(),
}).strict();
const policySchema = z.object({
  ackMinutes: z.number().int().min(1).max(30 * 24 * 60),
  resolveMinutes: z.number().int().min(1).max(90 * 24 * 60),
  pauseAllowed: z.boolean().default(true),
  pauseOnStatus: z.enum(['mitigated','investigating']).default('mitigated'),
  escalationMinutes: z.number().int().min(1).max(30 * 24 * 60).default(60),
}).strict();

export function adminRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, clock } = deps;

  app.get('/api/admin/overview', async (req) => {
    const ctx = requirePerm(req, deps, 'org:read');
    const org = db.get('SELECT * FROM organizations WHERE id = ?', ctx.orgId);
    const counts = {
      users: Number(db.get('SELECT COUNT(*) AS c FROM memberships WHERE org_id = ?', ctx.orgId)?.c ?? 0),
      assets: Number(db.get('SELECT COUNT(*) AS c FROM assets WHERE org_id = ?', ctx.orgId)?.c ?? 0),
      sites: Number(db.get('SELECT COUNT(*) AS c FROM sites WHERE org_id = ?', ctx.orgId)?.c ?? 0),
      regions: Number(db.get('SELECT COUNT(*) AS c FROM regions WHERE org_id = ?', ctx.orgId)?.c ?? 0),
      openIncidents: Number(db.get(`SELECT COUNT(*) AS c FROM incidents WHERE org_id = ? AND status IN ('open','acknowledged','investigating','mitigated')`, ctx.orgId)?.c ?? 0),
      activeWorkOrders: Number(db.get(`SELECT COUNT(*) AS c FROM work_orders WHERE org_id = ? AND status IN ('draft','assigned','scheduled','in_progress')`, ctx.orgId)?.c ?? 0),
      warehouses: Number(db.get('SELECT COUNT(*) AS c FROM warehouses WHERE org_id = ?', ctx.orgId)?.c ?? 0),
      products: Number(db.get('SELECT COUNT(*) AS c FROM products WHERE org_id = ?', ctx.orgId)?.c ?? 0),
    };
    return { org, counts };
  });

  app.get('/api/admin/users', async (req) => {
    const ctx = requirePerm(req, deps, 'users:read');
    const rows = db.all(
      `SELECT u.id, u.email, u.name, u.disabled, u.created_at, m.role, m.region_id, r.name AS region_name
         FROM memberships m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN regions r ON r.id = m.region_id
        WHERE m.org_id = ?
        ORDER BY u.name`, ctx.orgId);
    for (const row of rows) {
      row.skills = db.all(
        `SELECT s.name, us.level FROM user_skills us JOIN skills s ON s.id = us.skill_id WHERE us.user_id = ?`,
        row.id);
      row.active_work_orders = Number(db.get(
        `SELECT COUNT(*) AS c FROM work_orders WHERE org_id = ? AND assignee_id = ? AND status IN ('assigned','scheduled','in_progress')`,
        ctx.orgId, row.id)?.c ?? 0);
    }
    return rows;
  });

  app.post('/api/admin/users', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'users:write');
    const body = parse(createUserSchema, req.body);
    const email = body.email.trim().toLowerCase();
    if (db.get('SELECT 1 AS x FROM users WHERE email = ?', email)) {
      throw conflict('A user with this email already exists', 'email_taken');
    }
    if (body.regionId) {
      const r = db.get('SELECT 1 AS x FROM regions WHERE id = ? AND org_id = ?', body.regionId, ctx.orgId);
      if (!r) throw badRequest('Region not found in your organization');
    }
    const passwordHash = await hashPassword(body.password);
    const userId = newId('usr');
    const now = clock.now();
    db.tx(() => {
      db.run('INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
        userId, email, body.name.trim(), passwordHash, now);
      db.run('INSERT INTO memberships (org_id, user_id, role, region_id, created_at) VALUES (?, ?, ?, ?, ?)',
        ctx.orgId, userId, body.role, body.regionId ?? null, now);
      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: 'user.created', resourceType: 'user', resourceId: userId,
        after: { email, name: body.name, role: body.role }, // password excluded by schema + redaction
        requestId: ctx.requestId, ip: ctx.ip, createdAt: now,
      });
    });
    publishChange(deps, ctx, 'org.users_changed', {});
    return reply.code(201).send(db.get(
      'SELECT id, email, name, disabled, created_at FROM users WHERE id = ?', userId));
  });

  app.patch('/api/admin/users/:id', async (req) => {
    const ctx = requireWrite(req, deps, 'users:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(updateUserSchema, req.body);
    const membership = db.get('SELECT * FROM memberships WHERE org_id = ? AND user_id = ?', ctx.orgId, id);
    if (!membership) throw notFound('User is not a member of your organization');
    if (id === ctx.userId && (body.role !== undefined || body.disabled !== undefined)) {
      throw forbidden('You cannot change your own role or disabled state');
    }
    const demotingAdmin = body.role !== undefined && body.role !== 'admin' && String(membership.role) === 'admin';
    const disablingAdmin = body.disabled === true && String(membership.role) === 'admin';
    if (demotingAdmin || disablingAdmin) {
      const activeAdmins = Number(db.get(
        `SELECT COUNT(*) AS c FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.org_id = ? AND m.role = 'admin' AND u.disabled = 0`, ctx.orgId)?.c ?? 0);
      if (activeAdmins <= 1) {
        throw conflict('An organization must keep at least one active admin', 'last_admin');
      }
    }
    const now = clock.now();
    db.tx(() => {
      const sets: string[] = [];
      const params: unknown[] = [];
      if (body.name !== undefined) { sets.push('name = ?'); params.push(body.name.trim()); }
      if (sets.length) db.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
      if (body.disabled !== undefined) {
        db.run('UPDATE users SET disabled = ? WHERE id = ?', body.disabled ? 1 : 0, id);
        if (body.disabled) revokeAllUserSessions(db, id, clock);
      }
      if (body.role !== undefined) {
        db.run('UPDATE memberships SET role = ? WHERE org_id = ? AND user_id = ?', body.role, ctx.orgId, id);
      }
      if ('regionId' in body) {
        db.run('UPDATE memberships SET region_id = ? WHERE org_id = ? AND user_id = ?', body.regionId ?? null, ctx.orgId, id);
      }
      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: 'user.updated', resourceType: 'user', resourceId: id,
        before: { role: membership.role, disabled: db.get('SELECT disabled FROM users WHERE id = ?', id)?.disabled },
        after: body, requestId: ctx.requestId, ip: ctx.ip, createdAt: now,
      });
    });
    publishChange(deps, ctx, 'org.users_changed', {});
    return { ok: true };
  });

  app.delete('/api/admin/users/:id/membership', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'users:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    if (id === ctx.userId) throw forbidden('You cannot remove your own membership');
    const membership = db.get('SELECT role FROM memberships WHERE org_id = ? AND user_id = ?', ctx.orgId, id);
    if (!membership) throw notFound('User is not a member of your organization');
    if (String(membership.role) === 'admin') {
      const activeAdmins = Number(db.get(
        `SELECT COUNT(*) AS c FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.org_id = ? AND m.role = 'admin' AND u.disabled = 0`, ctx.orgId)?.c ?? 0);
      if (activeAdmins <= 1) throw conflict('An organization must keep at least one active admin', 'last_admin');
    }
    db.tx(() => {
      db.run('DELETE FROM memberships WHERE org_id = ? AND user_id = ?', ctx.orgId, id);
      revokeAllUserSessions(db, id, clock);
      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: 'user.removed_from_org', resourceType: 'user', resourceId: id,
        before: { role: membership.role },
        requestId: ctx.requestId, ip: ctx.ip, createdAt: clock.now(),
      });
    });
    publishChange(deps, ctx, 'org.users_changed', {});
    reply.code(204);
  });

  // ---------- skills ----------

  app.get('/api/admin/skills', async (req) => {
    const ctx = requirePerm(req, deps, 'users:read');
    return db.all(
      `SELECT s.*, (SELECT COUNT(*) FROM user_skills us WHERE us.skill_id = s.id) AS holder_count
         FROM skills s WHERE s.org_id = ? ORDER BY s.name`, ctx.orgId);
  });

  app.post('/api/admin/skills', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'users:write');
    const body = parse(skillSchema, req.body);
    if (db.get('SELECT 1 AS x FROM skills WHERE org_id = ? AND name = ?', ctx.orgId, body.name.trim())) {
      throw conflict('Skill already exists', 'skill_exists');
    }
    const id = newId('skl');
    db.run('INSERT INTO skills (id, org_id, name) VALUES (?, ?, ?)', id, ctx.orgId, body.name.trim());
    audit(deps, ctx, { action: 'skill.created', resourceType: 'skill', resourceId: id, after: { name: body.name } });
    return reply.code(201).send(db.get('SELECT * FROM skills WHERE id = ?', id));
  });

  app.put('/api/admin/users/:id/skills', async (req) => {
    const ctx = requireWrite(req, deps, 'users:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(userSkillsSchema, req.body);
    const membership = db.get('SELECT 1 AS x FROM memberships WHERE org_id = ? AND user_id = ?', ctx.orgId, id);
    if (!membership) throw notFound('User is not a member of your organization');
    db.tx(() => {
      db.run('DELETE FROM user_skills WHERE user_id = ? AND org_id = ?', id, ctx.orgId);
      for (const s of body.skills) {
        let skill = db.get('SELECT id FROM skills WHERE org_id = ? AND name = ?', ctx.orgId, s.name.trim());
        if (!skill) {
          const sid = newId('skl');
          db.run('INSERT INTO skills (id, org_id, name) VALUES (?, ?, ?)', sid, ctx.orgId, s.name.trim());
          skill = { id: sid };
        }
        db.run('INSERT INTO user_skills (org_id, user_id, skill_id, level) VALUES (?, ?, ?, ?)',
          ctx.orgId, id, String(skill.id), s.level);
      }
      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: 'user.skills_updated', resourceType: 'user', resourceId: id,
        after: { skills: body.skills }, requestId: ctx.requestId, ip: ctx.ip, createdAt: clock.now(),
      });
    });
    return { ok: true };
  });

  // ---------- availability & time off ----------

  app.get('/api/admin/users/:id/availability', async (req) => {
    const ctx = requirePerm(req, deps, 'users:read');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const membership = db.get('SELECT 1 AS x FROM memberships WHERE org_id = ? AND user_id = ?', ctx.orgId, id);
    if (!membership) throw notFound('User is not a member of your organization');
    const rows = db.all(
      'SELECT weekday, available FROM availability WHERE org_id = ? AND user_id = ? ORDER BY weekday',
      ctx.orgId, id);
    return rows.map((r) => ({ weekday: Number(r.weekday), available: Number(r.available) === 1 }));
  });

  app.put('/api/admin/users/:id/availability', async (req) => {
    const ctx = requireWrite(req, deps, 'users:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(availabilitySchema, req.body);
    const membership = db.get('SELECT 1 AS x FROM memberships WHERE org_id = ? AND user_id = ?', ctx.orgId, id);
    if (!membership) throw notFound('User is not a member of your organization');
    db.tx(() => {
      db.run('DELETE FROM availability WHERE user_id = ? AND org_id = ?', id, ctx.orgId);
      for (let day = 0; day <= 6; day++) {
        db.run('INSERT INTO availability (org_id, user_id, weekday, available) VALUES (?, ?, ?, ?)',
          ctx.orgId, id, day, body.weekdays.includes(day) ? 1 : 0);
      }
      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: 'user.availability_updated', resourceType: 'user', resourceId: id,
        after: { weekdays: body.weekdays }, requestId: ctx.requestId, ip: ctx.ip, createdAt: clock.now(),
      });
    });
    return { ok: true };
  });

  app.get('/api/admin/users/:id/time-off', async (req) => {
    const ctx = requirePerm(req, deps, 'users:read');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    return db.all(
      'SELECT * FROM time_off WHERE org_id = ? AND user_id = ? ORDER BY start_at', ctx.orgId, id);
  });

  app.post('/api/admin/users/:id/time-off', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'users:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(timeOffSchema, req.body);
    if (body.endAt <= body.startAt) throw badRequest('endAt must be after startAt');
    const membership = db.get('SELECT 1 AS x FROM memberships WHERE org_id = ? AND user_id = ?', ctx.orgId, id);
    if (!membership) throw notFound('User is not a member of your organization');
    const tid = newId('toff');
    db.run('INSERT INTO time_off (id, org_id, user_id, start_at, end_at, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      tid, ctx.orgId, id, body.startAt, body.endAt, body.reason ?? null, clock.now());
    audit(deps, ctx, {
      action: 'user.time_off_added', resourceType: 'user', resourceId: id,
      after: { start_at: body.startAt, end_at: body.endAt },
    });
    return reply.code(201).send(db.get('SELECT * FROM time_off WHERE id = ?', tid));
  });

  // ---------- SLA policies ----------

  app.get('/api/admin/sla-policies', async (req) => {
    const ctx = requirePerm(req, deps, 'sla:read');
    const rows = db.all('SELECT * FROM sla_policies WHERE org_id = ? ORDER BY severity', ctx.orgId);
    // Present defaults for severities without a configured policy.
    return ['sev1','sev2','sev3','sev4'].map((sev) => {
      const existing = rows.find((r) => String(r.severity) === sev);
      if (existing) return existing;
      const d = DEFAULT_POLICIES[sev]!;
      return {
        severity: sev, configured: false,
        ack_minutes: d.ackMinutes, resolve_minutes: d.resolveMinutes,
        pause_allowed: d.pauseAllowed ? 1 : 0, pause_on_status: d.pauseOnStatus,
        escalation_minutes: d.escalationMinutes,
      };
    });
  });

  app.put('/api/admin/sla-policies/:severity', async (req) => {
    const ctx = requireWrite(req, deps, 'org:write');
    const { severity } = parse(z.object({ severity: z.enum(['sev1','sev2','sev3','sev4']) }), req.params);
    const body = parse(policySchema, req.body);
    if (body.resolveMinutes <= body.ackMinutes) {
      throw badRequest('resolveMinutes must be greater than ackMinutes');
    }
    const existing = db.get('SELECT id FROM sla_policies WHERE org_id = ? AND severity = ?', ctx.orgId, severity);
    const now = clock.now();
    db.tx(() => {
      if (existing) {
        db.run(
          `UPDATE sla_policies SET ack_minutes = ?, resolve_minutes = ?, pause_allowed = ?, pause_on_status = ?, escalation_minutes = ?
            WHERE id = ?`,
          body.ackMinutes, body.resolveMinutes, body.pauseAllowed ? 1 : 0, body.pauseOnStatus, body.escalationMinutes,
          String(existing.id));
      } else {
        db.run(
          `INSERT INTO sla_policies (id, org_id, severity, ack_minutes, resolve_minutes, pause_allowed, pause_on_status, escalation_minutes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          newId('sla'), ctx.orgId, severity, body.ackMinutes, body.resolveMinutes,
          body.pauseAllowed ? 1 : 0, body.pauseOnStatus, body.escalationMinutes);
      }
      recordAudit(db, {
        orgId: ctx.orgId, actorId: ctx.userId, actorLabel: ctx.userEmail,
        action: 'sla.policy_updated', resourceType: 'sla_policy', resourceId: severity,
        after: body, requestId: ctx.requestId, ip: ctx.ip, createdAt: now,
      });
    });
    return { ok: true };
  });

  // ---------- job monitoring ----------

  app.get('/api/admin/jobs', async (req) => {
    const ctx = requirePerm(req, deps, 'users:read');
    const status = parse(z.object({ status: z.enum(['pending','running','succeeded','failed','dead']).optional() }), req.query).status;
    const stats = jobStats(db);
    const dead = listDead(db);
    const recent = status
      ? db.all('SELECT id, type, org_id, status, attempts, max_attempts, run_at, last_error, created_at FROM jobs WHERE org_id = ? AND status = ? ORDER BY updated_at DESC LIMIT 100', ctx.orgId, status)
      : db.all('SELECT id, type, org_id, status, attempts, max_attempts, run_at, last_error, created_at FROM jobs WHERE org_id = ? ORDER BY updated_at DESC LIMIT 100', ctx.orgId);
    return { stats, dead: dead.filter((d) => d.org_id === ctx.orgId || d.org_id === null), recent };
  });

  app.delete('/api/admin/sessions', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'users:write');
    const body = parse(z.object({ userId: uuidish }).strict(), req.body ?? {});
    if (body.userId !== ctx.userId) {
      const membership = db.get('SELECT 1 AS x FROM memberships WHERE org_id = ? AND user_id = ?', ctx.orgId, body.userId);
      if (!membership) throw notFound('User is not a member of your organization');
    }
    revokeAllUserSessions(db, body.userId, clock);
    audit(deps, ctx, { action: 'auth.sessions_revoked', resourceType: 'user', resourceId: body.userId });
    reply.code(204);
  });
}