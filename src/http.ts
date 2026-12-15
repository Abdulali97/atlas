import '@fastify/cookie'; // type augmentation for req.cookies
import type { FastifyRequest } from 'fastify';
import type { Db } from './db.ts';
import type { Clock } from './clock.ts';
import type { Config } from './config.ts';
import type { Permission } from './rbac.ts';
import { can } from './rbac.ts';
import { unauthorized, forbidden } from './errors.ts';
import { validateSessionToken, csrfMatches, SESSION_COOKIE, type AuthContext } from './sessions.ts';

export interface Deps {
  db: Db;
  clock: Clock;
  config: Config;
}

export function getAuthContext(req: FastifyRequest, deps: Deps): AuthContext | null {
  const cookie = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
  const validated = validateSessionToken(deps.db, deps.clock, cookie, deps.config.idleTtlMs);
  if (!validated) return null;
  return {
    sessionId: validated.sessionId,
    userId: validated.userId,
    userName: validated.userName,
    userEmail: validated.userEmail,
    orgId: validated.orgId,
    orgName: validated.orgName,
    role: validated.role,
    csrfToken: validated.csrfToken,
    requestId: req.id,
    ip: req.ip,
  };
}

export function requireAuth(req: FastifyRequest, deps: Deps): AuthContext {
  const ctx = getAuthContext(req, deps);
  if (!ctx) throw unauthorized();
  return ctx;
}

export function requirePerm(req: FastifyRequest, deps: Deps, perm: Permission): AuthContext {
  const ctx = requireAuth(req, deps);
  if (!can(ctx.role, perm)) throw forbidden(`Role '${ctx.role}' lacks permission '${perm}'`);
  return ctx;
}

/** For mutating requests: CSRF header check + permission check. */
export function requireWrite(req: FastifyRequest, deps: Deps, perm: Permission): AuthContext {
  const ctx = requireAuth(req, deps);
  const header = req.headers['x-csrf-token'];
  if (!csrfMatches(ctx.csrfToken, Array.isArray(header) ? header[0] : header)) {
    throw forbidden('Missing or invalid X-CSRF-Token header');
  }
  if (!can(ctx.role, perm)) throw forbidden(`Role '${ctx.role}' lacks permission '${perm}'`);
  return ctx;
}

export function clientIp(req: FastifyRequest): string {
  return req.ip;
}