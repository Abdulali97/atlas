import type { Db } from '../db.ts';
import type { Clock } from '../clock.ts';
import { sha256 } from '../ids.ts';
import { conflict } from '../errors.ts';

export interface IdempotentResult<T> {
  status: number;
  body: T;
  replayed: boolean;
}

/**
 * Idempotency-key wrapper for mutating endpoints.
 *
 * - No key supplied → executes `fn` directly (endpoint-level safety still applies).
 * - Key seen before with the SAME request hash → returns the stored response
 *   (replayed: true); the operation is NOT executed twice.
 * - Key seen before with a DIFFERENT request hash → 409 (key reuse attack /
 *   client bug).
 *
 * The key row is written inside the same transaction as `fn`, so a crashed or
 * failed request leaves no half-recorded key.
 */
export function withIdempotency<T>(
  db: Db,
  clock: Clock,
  opts: {
    orgId: string;
    scope: string;
    key: string | undefined;
    userId: string;
    request: unknown;
    fn: () => { status: number; body: T };
  },
): IdempotentResult<T> {
  const { orgId, scope, key, userId } = opts;
  if (!key) {
    return { ...opts.fn(), replayed: false };
  }
  if (key.length > 128) {
    throw conflict('Idempotency-Key too long (max 128)', 'idempotency_key_invalid');
  }
  const requestHash = sha256(JSON.stringify(opts.request ?? {}));

  const existing = db.get(
    'SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE org_id = ? AND scope = ? AND key = ?',
    orgId,
    scope,
    key,
  );
  if (existing) {
    if (String(existing.request_hash) !== requestHash) {
      throw conflict(
        'Idempotency-Key was already used with a different request body',
        'idempotency_key_reuse',
      );
    }
    return {
      status: Number(existing.response_status),
      body: JSON.parse(String(existing.response_body)) as T,
      replayed: true,
    };
  }

  return db.tx(() => {
    // Re-check INSIDE the write lock: a concurrent request with the same key
    // may have committed between our pre-check and acquiring the lock.
    // (BEGIN IMMEDIATE serializes writers, so this check is authoritative.)
    const raced = db.get(
      'SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE org_id = ? AND scope = ? AND key = ?',
      orgId,
      scope,
      key,
    );
    if (raced) {
      if (String(raced.request_hash) !== requestHash) {
        throw conflict(
          'Idempotency-Key was already used with a different request body',
          'idempotency_key_reuse',
        );
      }
      return {
        status: Number(raced.response_status),
        body: JSON.parse(String(raced.response_body)) as T,
        replayed: true,
      };
    }
    const result = opts.fn();
    db.run(
      `INSERT INTO idempotency_keys (org_id, scope, key, user_id, request_hash, response_status, response_body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      orgId,
      scope,
      key,
      userId,
      requestHash,
      result.status,
      JSON.stringify(result.body),
      clock.now(),
    );
    return { ...result, replayed: false };
  });
}