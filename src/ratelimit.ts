import type { Db } from './db.ts';
import type { Clock } from './clock.ts';
import { tooMany } from './errors.ts';

/**
 * Sliding-window rate limiter for authentication endpoints, backed by the
 * database so it survives restarts and works across processes.
 */
export function checkLoginRate(
  db: Db,
  clock: Clock,
  email: string,
  ip: string,
  windowMs: number,
  max: number,
): void {
  const cutoff = clock.now() - windowMs;
  const row = db.get(
    `SELECT COUNT(*) AS c FROM login_attempts WHERE at >= ? AND (email = ? OR ip = ?)`,
    cutoff,
    email.toLowerCase(),
    ip,
  );
  if (Number(row?.c ?? 0) >= max) {
    throw tooMany('Too many login attempts. Try again later.');
  }
}

export function recordLoginAttempt(db: Db, clock: Clock, email: string, ip: string, success: boolean): void {
  db.run(
    'INSERT INTO login_attempts (email, ip, at, success) VALUES (?, ?, ?, ?)',
    email.toLowerCase(),
    ip,
    clock.now(),
    success ? 1 : 0,
  );
  // Opportunistic cleanup of old rows (bounded work).
  db.run('DELETE FROM login_attempts WHERE at < ?', clock.now() - 24 * 60 * 60 * 1000);
}