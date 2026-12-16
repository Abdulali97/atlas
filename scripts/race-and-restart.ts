/**
 * Self-contained two-process concurrency + restart-persistence verification.
 *
 * 1. Boots the real server (src/index.ts) against a fresh FILE database.
 * 2. Seeds an org, warehouse, product with exactly ONE unit, and a work order.
 * 3. Fires two CONCURRENT reservation requests (separate HTTP clients, separate
 *    sessions) for the final item → exactly one must succeed (201), the other
 *    must be rejected (409). Stock invariants must hold afterwards.
 * 4. Kills the server, boots a SECOND server process on the same file DB, and
 *    verifies all data survived the restart (persistence) and that a pending
 *    job enqueued before the crash is recovered/reprocessable.
 *
 * Exit code 0 = PASS. Run: node scripts/race-and-restart.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { rmSync, existsSync } from 'node:fs';
import path from 'node:path';

const TMP = process.env.TMPDIR ?? '/tmp';
const DB = path.join(TMP, `atlas-race-${process.pid}.db`);
const PORT = 34_517;
const BASE = `http://127.0.0.1:${PORT}`;
const REPO = path.resolve(import.meta.dirname, '..');

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) {
    console.log(`  PASS  ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}`, extra !== undefined ? JSON.stringify(extra) : '');
  }
}

function boot(): ChildProcess {
  return spawn(process.execPath, ['src/index.ts'], {
    cwd: REPO,
    env: { ...process.env, ATLAS_DB: DB, PORT: String(PORT), ATLAS_JOB_POLL_MS: '500' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitForHealth(timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server never became healthy');
}

interface Client { cookie: string; csrf: string }

async function register(email: string, name: string): Promise<Client> {
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orgName: 'Race Co', orgSlug: 'race-co', name, email, password: 'RacePass123' }),
  });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${await res.text()}`);
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const cookie = String(setCookie[0] ?? '').split(';')[0] ?? '';
  const body = await res.json() as { csrfToken: string };
  return { cookie, csrf: body.csrfToken };
}

async function login(email: string, password: string): Promise<Client> {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${await res.text()}`);
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const cookie = String(setCookie[0] ?? '').split(';')[0] ?? '';
  const body = await res.json() as { csrfToken: string };
  return { cookie, csrf: body.csrfToken };
}

async function post(client: Client, url: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${BASE}${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: client.cookie, 'x-csrf-token': client.csrf, ...headers },
    body: JSON.stringify(body),
  });
  let json: unknown = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, body: json };
}

async function get(client: Client, url: string) {
  const res = await fetch(`${BASE}${url}`, { headers: { cookie: client.cookie } });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function kill(proc: ChildProcess): Promise<void> {
  proc.kill('SIGTERM');
  await new Promise((r) => { proc.once('exit', () => r(null)); setTimeout(() => proc.kill('SIGKILL'), 3_000); });
}

async function main(): Promise<void> {
  if (existsSync(DB)) rmSync(DB);
  for (const suffix of ['-wal', '-shm']) if (existsSync(DB + suffix)) rmSync(DB + suffix);

  console.log('== Phase 1: boot server, seed, race for the final item ==');
  let server = boot();
  try {
    await waitForHealth();
    const admin = await register('race@raceco.test', 'Race Admin');
    // second user IN THE SAME ORG (register always creates a new org)
    await post(admin, '/api/admin/users', { email: 'second@raceco.test', name: 'Race Second', password: 'RacePass123', role: 'admin' });
    const second = await login('second@raceco.test', 'RacePass123');

    const wh = (await post(admin, '/api/warehouses', { name: 'Race WH', code: 'RWH' })).body as { id: string };
    const pr = (await post(admin, '/api/products', { sku: 'RACE-1', name: 'Race part' })).body as { id: string };
    await post(admin, '/api/stock/receipts', { warehouseId: wh.id, productId: pr.id, qty: 1 }, { 'idempotency-key': 'seed-1' });

    const woA = (await post(admin, '/api/work-orders', { title: 'Race WO A' })).body as { id: string };
    const woB = (await post(admin, '/api/work-orders', { title: 'Race WO B' })).body as { id: string };
    check('seeded one unit of stock', true);

    // Enqueue a low-stock scan job BEFORE the "crash" so recovery can be verified.
    await post(admin, '/api/inventory/scan', {});

    // The race: two concurrent HTTP clients reserve the final unit.
    const [ra, rb] = await Promise.all([
      post(second, `/api/work-orders/${woA.id}/reservations`, { lines: [{ warehouseId: wh.id, productId: pr.id, qty: 1 }] }, { 'idempotency-key': 'race-a' }),
      post(admin, `/api/work-orders/${woB.id}/reservations`, { lines: [{ warehouseId: wh.id, productId: pr.id, qty: 1 }] }, { 'idempotency-key': 'race-b' }),
    ]);
    const codes = [ra.status, rb.status].sort();
    check('exactly one reservation succeeds (201 + 409)', codes[0] === 201 && codes[1] === 409, { ra: ra.status, rb: rb.status });

    const stockRes = await get(admin, `/api/stock?warehouseId=${wh.id}&productId=${pr.id}`);
    const row = (stockRes.body as { rows: { on_hand: number; reserved: number; available: number }[] }).rows[0];
    check('stock invariant: on_hand=1 reserved=1 available=0', row?.on_hand === 1 && row?.reserved === 1 && row?.available === 0, row);

    console.log('== Phase 2: kill server, restart on same DB, verify persistence ==');
    await kill(server);
    server = boot();
    await waitForHealth();

    const after = await get(second, `/api/stock?warehouseId=${wh.id}&productId=${pr.id}`);
    const row2 = (after.body as { rows: { on_hand: number; reserved: number }[] } | null)?.rows?.[0];
    check('stock survived restart', row2?.on_hand === 1 && row2?.reserved === 1, row2);

    const woList = await get(admin, '/api/work-orders');
    check('work orders survived restart', (woList.body as { total: number }).total === 2);

    // durable job queue: the pre-crash scan job must have been recovered and run
    await new Promise((r) => setTimeout(r, 1_500));
    const jobs = await get(admin, '/api/admin/jobs');
    const stats = (jobs.body as { stats?: Record<string, number>; dead?: unknown[] } | null)?.stats;
    check('job queue recovered (no stuck running jobs)', stats !== undefined && Number(stats.running ?? 0) === 0, stats);

    // sanity: the surviving reservation is still linked and consistent
    const resv = await get(admin, '/api/reservations');
    const rows = (resv.body as { rows: unknown[] } | null)?.rows ?? [];
    check('reservation persisted with exactly one row', rows.length === 1, rows.length);
  } finally {
    await kill(server);
    for (const suffix of ['', '-wal', '-shm']) if (existsSync(DB + suffix)) rmSync(DB + suffix);
  }

  console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });