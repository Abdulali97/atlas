import type { Db } from '../db.ts';
import type { Clock } from '../clock.ts';
import { claimDue, markSucceeded, markFailed, recoverStaleJobs, type JobRow } from './queue.ts';
import { newId } from '../ids.ts';

export interface JobExecContext {
  db: Db;
  clock: Clock;
  jobId: string;
  orgId: string | null;
  payload: Record<string, unknown>;
}

export type JobHandler = (ctx: JobExecContext) => Promise<void> | void;

export interface RunnerOptions {
  handlers: Record<string, JobHandler>;
  pollMs?: number;
  staleMs?: number;
  workerId?: string;
  recoverOnStart?: boolean;
}

/**
 * Durable job runner. Real-time deployment uses the polling loop; tests call
 * `tickOnce()` directly with a ManualClock so no wall-clock waiting is needed.
 * Handlers must be idempotent: a job may run more than once after a crash.
 */
export class JobRunner {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  readonly workerId: string;
  private db: Db;
  private clock: Clock;
  private handlers: Record<string, JobHandler>;
  private pollMs: number;
  private staleMs: number;
  private recoverOnStart: boolean;

  constructor(db: Db, clock: Clock, opts: RunnerOptions) {
    this.db = db;
    this.clock = clock;
    this.workerId = opts.workerId ?? newId('wrk');
    this.handlers = opts.handlers;
    this.pollMs = opts.pollMs ?? 1000;
    this.staleMs = opts.staleMs ?? 60_000;
    this.recoverOnStart = opts.recoverOnStart ?? true;
  }

  start(): void {
    if (this.recoverOnStart) {
      recoverStaleJobs(this.db, this.clock, this.staleMs);
    }
    this.stopped = false;
    const loop = async () => {
      if (this.stopped) return;
      try {
        await this.tickOnce();
      } catch (err) {
        // Runner must never die on a tick error.
        console.error('[jobs] tick error', err);
      }
      if (!this.stopped) this.timer = setTimeout(loop, this.pollMs);
    };
    this.timer = setTimeout(loop, 0);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Process all currently-due jobs once. Returns how many ran. */
  async tickOnce(): Promise<number> {
    const claimed = claimDue(this.db, this.clock, this.workerId, 25);
    for (const job of claimed) {
      await this.execute(job);
    }
    return claimed.length;
  }

  private async execute(job: JobRow): Promise<void> {
    const handler = this.handlers[job.type];
    if (!handler) {
      markFailed(this.db, this.clock, job.id, `no handler registered for job type '${job.type}'`);
      return;
    }
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(job.payload) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    const ctx: JobExecContext = {
      db: this.db,
      clock: this.clock,
      jobId: job.id,
      orgId: job.org_id,
      payload,
    };
    try {
      await handler(ctx);
      markSucceeded(this.db, this.clock, job.id);
    } catch (err) {
      markFailed(this.db, this.clock, job.id, err instanceof Error ? err.message : String(err));
    }
  }
}