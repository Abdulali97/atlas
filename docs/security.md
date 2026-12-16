# ATLAS security

Threat model: a multi-tenant app on a single host where the enemies are (a) one
tenant probing another, (b) a stolen or guessed credential, (c) a malicious or
buggy client sending malformed/hostile input, (d) an insider rewriting history.
Controls below are implemented and covered by `tests/security/` and
`tests/integration/tenancy.test.ts` + `rbac.test.ts`.

## Implemented controls

**Authentication**
- Passwords: scrypt (N=2^15=32768, r=8, p=1, 64-byte key), per-user random salt,
  constant-time compare. Plaintext never persisted, never logged, never echoed in
  responses; the stored format is `scrypt$N$r$p$salt$hash`.
- Sessions: opaque random token in an HttpOnly, SameSite=Lax cookie; only a SHA-256
  hash of the token is stored. Absolute TTL (8 h) + idle TTL (1 h); expiry swept by
  the `session_purge` job.
- Login rate limiting: fixed window per IP+email (`ATLAS_LOGIN_WINDOW_MS`/`MAX`,
  default 10 per 5 min), with `login_attempts` recording; locked-out callers get 429.
- Password change requires the current password and revokes nothing by default but
  is audited; admin disable/enable of a user revokes all their sessions.

**Authorization**
- Six-role RBAC matrix (`src/rbac.ts`), 21 permission strings, checked **server-side
  on every route** via `requireWrite`/guards. The frontend hides what you cannot do
  but never decides it.
- Tenancy: every query filters by the session's `org_id`; org switching re-issues
  the context. Integration tests probe every list/detail/mutation endpoint across
  two orgs and assert 404/403 on cross-org ids (no id enumeration oracle beyond
  existence-free 404s).
- Separation of duties: assignees cannot approve/reject their own work orders;
  engineers transition only their own; approval requires `workorders:approve`.
- State machines are enforced in the service layer and re-checked inside the write
  transaction, so a stale UI cannot produce illegal transitions.

**Request integrity**
- CSRF: per-session double-submit token, stored on the session row and compared in
  constant time; all mutating methods require a matching `x-csrf-token` header;
  mismatch → 403. The session token itself is stored only as SHA-256, so a database
  leak alone yields CSRF values but no usable cookie.
- Strict zod validation on params/body/query: unknown keys rejected (blocks
  mass-assignment, e.g. injecting `org_id` or `role` into a profile PATCH).
- Field whitelists in handlers: updates set named columns only.
- `Idempotency-Key` required on all stock-mutating endpoints; keys stored with a
  request fingerprint — same key + different body → 409, same key + same body →
  replay of the original response.
- Optimistic concurrency (`work_orders.version`) for human-driven updates; 409 on
  stale writes.
- Request IDs on every response and audit row for correlation.

**Data protection**
- Audit events are append-only and **redacted before insert**: any field named
  password/secret/token/key/credential (case-insensitive, recursive) becomes
  `[redacted]`; unit-tested against every seeded audit action plus synthetic
  payloads containing secrets.
- SQL is parameterized everywhere (no string interpolation of user input); ids are
  validated by the `uuidish` schema before reaching SQL.
- SSE streams are filtered per subscriber: an engineer's stream cannot carry events
  for data they lack permissions for; payloads carry ids/statuses only.
- Rate limiting on login; global request-size limits from Fastify defaults.
- Errors: 500s return `{code, message, requestId}` only; stacks go to server logs.
  In production (`NODE_ENV=production`) zod detail is minimized.

**Operational**
- Binds to 127.0.0.1 by default; no external interfaces, no telemetry, no outbound
  calls of any kind.
- Demo credentials are documented in the README and are the only known passwords.

## Residual risks (stated plainly)

1. **Single-process trust boundary.** The job worker, SSE hub and API share one
   process and one SQLite file. A compromised dependency in the server process can
   touch everything. Acceptable for a local, single-host deployment; a multi-node
   deployment would need a real broker and per-node credentials.
2. **CSRF token is double-submit, not synchronizer-token-server-stored.** It is
   bound to the session row, so a stolen-session attacker with the cookie but not
   the token (cross-origin scripts cannot read it) is still blocked; however, an
   XSS that can read the page *can* read the token too — the usual XSS caveat.
   HttpOnly cookies and a same-origin SPA keep this small but real.
3. **Rate limiting is in-memory.** Restarts reset windows; a distributed deployment
   would need a shared store.
4. **scrypt parameters are fixed**, not per-user adaptive; a future hardware
   upgrade path (argon2id) would be preferable.
5. **SQLite single-writer** serializes all mutations; fine at demo/departmental
   scale, a throughput ceiling at enterprise scale.
6. **Audit redaction is name-based.** A secret stored under an innocuous field name
   (e.g. `notes: "hunter2"`) would be recorded verbatim. Mitigation: handlers never
   place credentials in audited payloads, and tests cover the known actions.
7. **Session tokens are hash-stored but not rotated** on privilege change; org
   switch and password change do not rotate the cookie (they do revoke on disable).
8. **Demo seed contains predictable data** (ids, emails). By design for a local
   demo; not suitable as production data.

## What an attacker gets from cross-org probing

Ids are random (`usr_…`, `inc_…` prefixed, ~80 bits of entropy from
`crypto.randomBytes`), and cross-org reads return 404 rather than 403, so probing
reveals nothing about existence across tenants. Tests assert this on assets,
incidents, work orders, stock and reservations.