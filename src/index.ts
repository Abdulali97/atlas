import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { systemClock } from './clock.ts';
import { buildApp } from './app.ts';
import { JobRunner } from './jobs/runner.ts';
import { registerJobHandlers } from './jobs/workers.ts';
import { enqueue } from './jobs/queue.ts';
import type { Deps } from './http.ts';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = openDb(config.dbPath);
  const deps: Deps = { db, clock: systemClock, config };

  const app = await buildApp(deps);

  // Durable job runner: recovers jobs interrupted by a previous crash on start.
  const runner = new JobRunner(db, systemClock, {
    handlers: registerJobHandlers(),
    pollMs: config.jobPollMs,
    staleMs: config.jobStaleMs,
  });
  runner.start();

  // Recurring schedules enqueued as durable, deduplicated jobs:
  //  - SLA scan every minute
  //  - low-stock scan every 5 minutes
  //  - session purge every hour
  const schedule = setInterval(() => {
    const now = systemClock.now();
    enqueue(db, systemClock, { type: 'sla_scan', dedupeKey: `sla_scan:${Math.floor(now / 60_000)}` });
    enqueue(db, systemClock, { type: 'low_stock_scan', dedupeKey: `low_stock_scan:${Math.floor(now / 300_000)}` });
    enqueue(db, systemClock, { type: 'session_purge', dedupeKey: `session_purge:${Math.floor(now / 3_600_000)}` });
  }, 10_000);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[atlas] ${signal} received, shutting down gracefully...`);
    clearInterval(schedule);
    runner.stop();
    try {
      await app.close();
    } catch (err) {
      console.error('[atlas] error closing http server', err);
    }
    db.close();
    console.log('[atlas] shutdown complete');
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  try {
    await app.listen({ port: config.port, host: config.host });
    console.log(`[atlas] ATLAS listening on http://${config.host}:${config.port} (db: ${config.dbPath})`);
  } catch (err) {
    console.error('[atlas] failed to start:', err);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[atlas] fatal:', err);
  process.exit(1);
});