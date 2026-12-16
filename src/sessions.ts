import type { Db } from './db.ts';
import type { Clock } from './clock.ts';
import { randomToken, sha256 } from './ids.ts';
import { safeEqual } from './security.ts';
import type { Role } from './rbac.ts';

export const SESSION_COOKIE = 'atlas_session';

export interface SessionRecord {
  id: string;
  userId: string;
  orgId: string;
  csrfToken: string;
  expiresAt: number;
}

export interface AuthContext {
  sessionId: string;
  userId: string;
  userName: string;
  userEmail: string;
  orgId: string;
  orgName: string;
  role: Role;
  csrfToken: string;
  requestId: string;
  ip: string;
}

export interface CreateSessionInput {
  userId: string;
  orgId: string;
  clock: Clock;
  sessionTtlMs: number;
}

export function createSession(db: Db, input: CreateSessionInput): { token: string; session: SessionRecord } {
  const token = randomToken(32);
  const id = sha256(token);
  const csrfToken = randomToken(24);
  const now = input.clock.now();
  db.run(
    `INSERT INTO sessions (id, user_id, org_id, csrf_token, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id, // sha256(token): the DB never stores the raw session token
    input.userId,
    input.orgId,
    csrfToken,
    now,
    now,
    now + input.sessionTtlMs,
  );
  return {
    token,
    session: { id, userId: input.userId, orgId: input.orgId, csrfToken, expiresAt: now + input.sessionTtlMs },
  };
}

export interface ValidatedSession {
  sessionId: string;
  userId: string;
  orgId: string;
  role: Role;
  csrfToken: string;
  userName: string;
  userEmail: string;
  orgName: string;
}

/**
 * Validate a session cookie token. Returns null when the session is unknown,
 * revoked, expired, idle-expired, or the user is disabled / lost membership.
 * Slides `last_seen_at` at most once per minute per session.
 */
export function validateSessionToken(
  db: Db,
  clock: Clock,
  token: string | undefined,
  idleTtlMs: number,
): ValidatedSession | null {
  if (!token) return null;
  const id = sha256(token);
  const row = db.get(
    `SELECT s.id, s.user_id, s.org_id, s.csrf_token, s.expires_at, s.last_seen_at,
            u.name AS user_name, u.email AS user_email, u.disabled,
            m.role, o.name AS org_name
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN memberships m ON m.org_id = s.org_id AND m.user_id = s.user_id
       JOIN organizations o ON o.id = s.org_id
      WHERE s.id = ? AND s.revoked_at IS NULL`,
    id,
  );
  if (!row) return null;
  const now = clock.now();
  const expiresAt = Number(row.expires_at);
  const lastSeen = Number(row.last_seen_at);
  if (Number(row.disabled) === 1) return null;
  if (now >= expiresAt) return null;
  if (now - lastSeen >= idleTtlMs) return null;
  if (now - lastSeen > 60_000) {
    db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', now, id);
  }
  return {
    sessionId: String(row.id),
    userId: String(row.user_id),
    orgId: String(row.org_id),
    role: row.role as Role,
    csrfToken: String(row.csrf_token),
    userName: String(row.user_name),
    userEmail: String(row.user_email),
    orgName: String(row.org_name),
  };
}

export function revokeSession(db: Db, sessionId: string, clock: Clock): void {
  db.run('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', clock.now(), sessionId);
}

export function revokeAllUserSessions(db: Db, userId: string, clock: Clock): void {
  db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', clock.now(), userId);
}

export function purgeExpiredSessions(db: Db, clock: Clock): void {
  db.run('DELETE FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)',
    clock.now(), clock.now() - 24 * 60 * 60 * 1000);
}

export function csrfMatches(sessionCsrf: string, header: string | undefined): boolean {
  if (!header) return false;
  return safeEqual(sessionCsrf, header);
}