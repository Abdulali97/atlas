import type { Db } from '../db.ts';
import type { Clock } from '../clock.ts';
import { newId } from '../ids.ts';

export type JobStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'dead';

export interface JobRow {
  id: string;
  org_id: string | null;
  type: string;
  payload: string;
  run_at: number;
  attempts: number;
  max_attempts: number;
  status: JobStatus;
  last_error: string | null;
  dedupe_key: string | null;
  locked_by: string | null;
  locked_at: number | null;
}

export interface EnqueueInput {
  type: string;
  orgId?: string | null;
  payload?: unknown;
  runAt?: number;
  maxAttempts?: number;
  dedupeKey?: string | null;
}

/** Exponential backoff: 30s * 2^(attempts-1), capped at 30m. */
export function backoffMs(attempts: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 30 * 60_000);
}

export function enqueue(db: Db, clock: Clock, input: EnqueueInput): { id: string; created: boolean } {
  const now = clock.now();
  if (input.dedupeKey) {
    const existing = db.get('SELECT id FROM jobs WHERE dedupe_key = ?', input.dedupeKey);
    if (existing) return { id: String(existing.id), created: false };
  }
  const id = newId('job');
  db.run(
    `INSERT INTO jobs (id, org_id, type, payload, run_at, attempts, max_attempts, status,
                       dedupe_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, 'pending', ?, ?, ?)`,
    id,
    input.orgId ?? null,
    input.type,
    JSON.stringify(input.payload ?? {}),
    input.runAt ?? now,
    input.maxAttempts ?? 5,
    input.dedupeKey ?? null,
    now,
    now,
  );
  return { id, created: true };
}

/**
 * Atomically claim up to `limit` due jobs. Returns the claimed rows.
 * Safe across processes: the claim is a single conditional UPDATE guarded by
 * the SQLite write lock; a job can only be claimed once.
 */
export function claimDue(db: Db, clock: Clock, workerId: string, limit = 10): JobRow[] {
  const now = clock.now();
  db.run(
    `UPDATE jobs SET status = 'running', locked_by = ?, locked_at = ?, attempts = attempts + 1,
            last_run_at = ?, updated_at = ?
      WHERE id IN (
        SELECT id FROM jobs
         WHERE status = 'pending' AND run_at <= ?
         ORDER BY run_at ASC
         LIMIT ?
      )`,
    workerId,
    now,
    now,
    now,
    now,
    limit,
  );
  return db.all(
    'SELECT * FROM jobs WHERE status = ? AND locked_by = ? ORDER BY run_at ASC LIMIT ?',
    'running',
    workerId,
    limit,
  ) as unknown as JobRow[];
}

export function markSucceeded(db: Db, clock: Clock, jobId: string): void {
  const now = clock.now();
  db.run(
    "UPDATE jobs SET status = 'succeeded', locked_by = NULL, locked_at = NULL, last_error = NULL, updated_at = ? WHERE id = ?",
    now,
    jobId,
  );
}

export function markFailed(db: Db, clock: Clock, jobId: string, error: string): void {
  const now = clock.now();
  const job = db.get('SELECT attempts, max_attempts FROM jobs WHERE id = ?', jobId);
  if (!job) return;
  const attempts = Number(job.attempts);
  const maxAttempts = Number(job.max_attempts);
  if (attempts >= maxAttempts) {
    db.run(
      "UPDATE jobs SET status = 'dead', last_error = ?, locked_by = NULL, locked_at = NULL, updated_at = ? WHERE id = ?",
      error.slice(0, 2000),
      now,
      jobId,
    );
  } else {
    db.run(
      "UPDATE jobs SET status = 'pending', last_error = ?, run_at = ?, locked_by = NULL, locked_at = NULL, updated_at = ? WHERE id = ?",
      error.slice(0, 2000),
      now + backoffMs(attempts),
      now,
      jobId,
    );
  }
}

/** Recovery after restart: re-queue jobs stuck in 'running' beyond staleMs. */
export function recoverStaleJobs(db: Db, clock: Clock, staleMs: number): number {
  const cutoff = clock.now() - staleMs;
  const res = db.run(
    `UPDATE jobs SET status = 'pending', locked_by = NULL, locked_at = NULL, updated_at = ?
      WHERE status = 'running' AND (locked_at IS NULL OR locked_at < ?)`,
    clock.now(),
    cutoff,
  );
  return Number(res.changes);
}

export function listDead(db: Db, orgId?: string): JobRow[] {
  if (orgId) {
    return db.all("SELECT * FROM jobs WHERE status = 'dead' AND org_id = ? ORDER BY updated_at DESC", orgId) as unknown as JobRow[];
  }
  return db.all("SELECT * FROM jobs WHERE status = 'dead' ORDER BY updated_at DESC LIMIT 100") as unknown as JobRow[];
}

export function jobStats(db: Db): Record<JobStatus, number> {
  const rows = db.all('SELECT status, COUNT(*) AS c FROM jobs GROUP BY status');
  const stats: Record<JobStatus, number> = { pending: 0, running: 0, succeeded: 0, failed: 0, dead: 0 };
  for (const r of rows) stats[r.status as JobStatus] = Number(r.c);
  return stats;
}