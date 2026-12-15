import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from './errors.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = path.resolve(here, '..', 'migrations');

export type Row = Record<string, unknown>;

/**
 * Thin wrapper over node:sqlite with:
 *  - WAL + foreign keys enforced
 *  - nested-safe transactions via BEGIN IMMEDIATE
 *  - a small query helper surface used across services
 */
export class Db {
  readonly raw: DatabaseSync;
  private txDepth = 0;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.raw = new DatabaseSync(dbPath);
    this.raw.exec('PRAGMA journal_mode = WAL');
    this.raw.exec('PRAGMA foreign_keys = ON');
    this.raw.exec('PRAGMA busy_timeout = 5000');
    this.raw.exec('PRAGMA synchronous = NORMAL');
  }

  close(): void {
    try {
      this.raw.close();
    } catch {
      /* already closed */
    }
  }

  all(sql: string, ...params: unknown[]): Row[] {
    return this.raw.prepare(sql).all(...(params as never[])) as Row[];
  }

  get(sql: string, ...params: unknown[]): Row | undefined {
    return this.raw.prepare(sql).get(...(params as never[])) as Row | undefined;
  }

  /** Returns number of affected rows (for UPDATE/DELETE/INSERT). */
  run(sql: string, ...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint } {
    return this.raw.prepare(sql).run(...(params as never[]));
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  /**
   * Run fn inside a transaction. BEGIN IMMEDIATE takes the write lock up front
   * so concurrent writers fail fast (SQLITE_BUSY) instead of deadlocking at
   * commit. Nested calls join the outer transaction (savepoint-free; use
   * separate Db connections or sequential logic if you need true nesting).
   */
  tx<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      this.txDepth++;
      try {
        return fn();
      } finally {
        this.txDepth--;
      }
    }
    this.raw.exec('BEGIN IMMEDIATE');
    this.txDepth = 1;
    try {
      const result = fn();
      this.raw.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.raw.exec('ROLLBACK');
      } catch {
        /* connection may already be unusable */
      }
      throw err;
    } finally {
      this.txDepth = 0;
    }
  }

  migrate(): void {
    this.raw.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    )`);
    const applied = new Set(
      (this.all('SELECT version FROM schema_migrations') as { version: number }[]).map((r) => r.version),
    );
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const file of files) {
      const version = Number(file.match(/^(\d+)/)?.[1] ?? NaN);
      if (!Number.isInteger(version)) throw new Error(`bad migration filename: ${file}`);
      if (applied.has(version)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      this.raw.exec('BEGIN IMMEDIATE');
      try {
        this.raw.exec(sql);
        this.raw
          .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
          .run(version, Date.now());
        this.raw.exec('COMMIT');
      } catch (err) {
        this.raw.exec('ROLLBACK');
        throw new AppError(500, 'migration_failed', `Migration ${file} failed: ${(err as Error).message}`);
      }
    }
  }

  /** Monotonic per-org sequence for human-readable numbers (INC-0001 etc). */
  nextSequence(orgId: string, name: string): number {
    this.raw
      .prepare(
        `INSERT INTO org_sequences (org_id, name, value) VALUES (?, ?, 1)
         ON CONFLICT(org_id, name) DO UPDATE SET value = value + 1`,
      )
      .run(orgId, name);
    const row = this.get('SELECT value FROM org_sequences WHERE org_id = ? AND name = ?', orgId, name);
    return Number(row?.value ?? 1);
  }
}

export function openDb(dbPath: string): Db {
  const db = new Db(dbPath);
  db.migrate();
  return db;
}