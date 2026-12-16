# ATLAS — Implementation Progress

Persistent progress document. Update after each milestone. Recover from here after interruptions.

## Stack decision (2026-12-15)
- Backend: Node.js 24 native TypeScript (type stripping, `node src/*.ts`), Fastify 5, node:sqlite (built-in, real transactions, WAL), zod validation.
- Frontend: React 19 + Vite 7 + react-router-dom 7, hand-rolled SVG charts, single CSS design system (dark/light).
- Tests: vitest (unit/integration/concurrency/security), playwright-core driving system Chrome for E2E.
- Jobs: DB-backed durable queue with injectable clock (ManualClock in tests).
- No Docker, no external services. Single-process modular monolith.

## Milestones
- [x] M1 Scaffold: repo, deps, config, db layer, migrations, app bootstrap
- [x] M2 Auth: scrypt passwords, sessions, CSRF, rate limit, RBAC, tenant isolation (15 integration tests)
- [x] M3 Assets: CRUD, hierarchy, search/filter/pagination, dependencies + cycle detection, maintenance
- [x] M4 Incidents: state machine, timeline, comments, assignment, escalation, dedupe, SSE (14 integration tests)
- [x] M5 Work orders: state machine, checklists, evidence, approval, OCC, recommendations (11 integration tests)
- [x] M6 Inventory: ledger, reservations, transfers, idempotency, low-stock (8 integration tests)
- [x] M7 SLA + jobs: policies, deadlines, breaches, pause/resume, durable queue, retry/backoff, recovery (7 job tests)
- [x] M8 Audit + analytics: audit events w/ redaction, metrics, CSV export (9 analytics tests)
- [x] M9 Seed: 2 orgs, deterministic, all required volumes (60 assets, 32 incidents,
      52 WOs, 32 products, 14 users; breached + paused SLA examples; no duplication on re-run)
- [x] M10 Frontend: 13 screens, dark+light themes, a11y (roving table nav, focus restore,
      aria labels), hand-rolled SVG charts with palette-validated colors
- [x] M11 Tests: 161 passing across 12 files (unit/integration/concurrency/security)
- [x] M12 E2E: playwright + system Chrome, 32/32 checks, 23 screenshots, zero console errors
- [x] M13 Docs: README, architecture, data-model, api, openapi.yaml, security, analytics

## Concurrency verification (2026-12-15/16)
- tests/concurrency/invariants.test.ts: final-item race, shared idempotency key, WO OCC race,
  double worker claim, concurrent incident transitions — all green in-process.
- scripts/race-and-restart.ts: REAL two-process test — boots server on a file DB, fires two
  concurrent HTTP reservations for the final unit (exactly one 201 + one 409), then kills the
  server and restarts it: stock/WOs/reservations persist and the job queue recovers. ALL PASS.
- Fixed withIdempotency: re-check the key INSIDE the write lock (concurrent first-use now replays).
- Fixed evaluateBreaches: explicitly-breached ackState now counts as breached (SLA scan escalation).

## Bug fixes found by tests (2026-12-15)
- ensureSlaRow: FK violation from fabricated policy_id → incident_sla.policy_id now nullable (NULL = default policy).
- Dedupe: UNIQUE(org_id,dedupe_key) rejected detected duplicates → duplicate rows store NULL key; close releases the claim.
- applyEscalation inserted into missing `alerts` table → added generic alerts table to migration.
- Incident timeline payload now parsed to JSON object in API responses.
- **CRITICAL**: WO transitions all 409'd — executeTransition bumpVersion'd then re-checked the stale version in the UPDATE.
- createWorkOrder returned raw row → now returns full woDto (checklist/required_skills included).
- WO list now scoped to assignee for engineers (matches detail-route restriction).

## Session 2026-12-16 (final push)
- **CRITICAL**: seed wrote the WO sequence under `workorder` while the service reads
  `work_order` → first runtime WO creation 500'd on `UNIQUE(org_id, number)`.
  Fixed the key in src/seed.ts; DB reseeded; E2E now creates WOs from incidents.
- Config bug (earlier same day): `pathToFileURL(...).pathname` double-prefixed the
  repo root → SPA 404s and a stray empty DB; fixed with `fileURLToPath`.
- Client: toast feedback added to every mutating action that lacked it (WO from
  incident, transitions, escalations, comments, checklist adds); ReserveModal selects
  got aria-labels; WoTransitionModal only fetches the member directory when the
  assignee picker is shown AND the role has users:read (engineer 403s gone).
- E2E harness: toast assertions wait for the *expected* toast (stale 5.2s toasts were
  being read); WO status pills are humanized ("in progress") so selectors follow;
  resolution step navigates to a captured incident URL instead of goBack().
- Docs written: README.md + docs/{architecture,data-model,api,openapi.yaml,security,
  analytics}.md. openapi.yaml parses (63 paths, 82 operations).

## Next up (optional polish only — all milestones complete)
1. Rotate sessions on privilege change (security.md residual risk #7).
2. Consider argon2id if a hardware upgrade path appears (residual risk #4).
3. Multi-node story (queue broker, shared rate-limit store) — out of scope for local deploy.

## Environment notes
- Sandbox: each Bash call has a private network → start server + drive it in ONE call for tests.
- Permission validator rejects some compound commands; keep Bash calls simple, use Write tool for files.
- git identity: sandbox makes .git/config read-only → commit with `git -c user.name=... -c user.email=...`.
- Chrome at /usr/bin/google-chrome (use playwright-core executablePath, no browser download).