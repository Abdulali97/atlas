// ATLAS end-to-end verification: boots the real server against a copy of the
// seeded database, drives the full ops flow in headless Chrome (playwright-core
// + system chrome), captures screenshots, and asserts every step.
//
// Flow: login → incident → transitions → work order → assignment → reservation
//       → engineer completion → supervisor approval → incident resolution → close
//       → tour of every screen → theme toggle → console-error audit.
//
// Usage: node tests/e2e/run-all.mjs   (self-contained: starts + stops the server)

import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const shotsDir = path.join(here, 'screenshots');
const PORT = 34611;
const BASE = `http://127.0.0.1:${PORT}`;
const EXECUTABLE = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';

fs.mkdirSync(shotsDir, { recursive: true });
for (const f of fs.readdirSync(shotsDir)) fs.rmSync(path.join(shotsDir, f), { force: true });

// ---------- results plumbing ----------

const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const consoleErrors = [];
// Benign by design: the unauthenticated boot probe (/api/auth/me → 401) and the
// engineer role hitting analytics it has no permission for (403).
function isBenign(msg) {
  const url = msg.location()?.url ?? '';
  const text = msg.text();
  if (url.includes('/api/auth/me') && text.includes('401')) return true;
  if (url.includes('/api/analytics/') && text.includes('403')) return true;
  return false;
}
function wireConsole(page, tag) {
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !isBenign(msg)) consoleErrors.push(`[${tag}] ${msg.text()} ${msg.location()?.url ?? ''}`);
  });
  page.on('pageerror', (err) => consoleErrors.push(`[${tag}] pageerror: ${err.message}`));
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`), fullPage: false });
}

async function waitHealthy(timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

// ---------- database copy (keep the demo DB pristine) ----------

const dbSrc = path.join(repoRoot, 'data', 'atlas.db');
if (!fs.existsSync(dbSrc)) {
  console.error('Seeded database missing. Run: node src/seed.ts --reset');
  process.exit(1);
}
const dbCopy = path.join(repoRoot, 'tests', 'e2e', 'atlas-e2e.db');
for (const suffix of ['', '-wal', '-shm']) {
  const src = dbSrc + suffix;
  if (fs.existsSync(src)) fs.copyFileSync(src, dbCopy + suffix);
}

// ---------- server ----------

const server = spawn(process.execPath, [path.join(repoRoot, 'src', 'index.ts')], {
  cwd: repoRoot,
  env: { ...process.env, PORT: String(PORT), ATLAS_DB: dbCopy, ATLAS_JOB_POLL_MS: '1000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });

function shutdown() {
  try { server.kill('SIGTERM'); } catch { /* already gone */ }
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(dbCopy + suffix, { force: true }); } catch { /* ignore */ }
  }
}
process.on('exit', shutdown);

const up = await waitHealthy();
if (!up) {
  console.error('Server failed to start:\n' + serverLog);
  process.exit(1);
}
console.log(`server up on ${BASE}\n`);

// ---------- api helper (for picking reservation targets) ----------

async function apiLogin(email, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`api login failed: ${res.status}`);
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
  const body = await res.json();
  return { cookie, csrf: body.csrfToken };
}

const adminApi = await apiLogin('boss@acme.test', 'DemoPass123');
const stockRes = await fetch(`${BASE}/api/stock?limit=200`, { headers: { Cookie: adminApi.cookie } });
const stockJson = await stockRes.json();
if (!stockJson.rows) throw new Error(`stock fetch failed (${stockRes.status}): ${JSON.stringify(stockJson).slice(0, 200)}`);
const target = stockJson.rows.find((r) => r.available >= 5);
if (!target) throw new Error('No stock row with available >= 5 — seed insufficient for reservation test');

// ---------- browser ----------

const browser = await chromium.launch({
  executablePath: EXECUTABLE,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
wireConsole(page, 'admin');

let incUrl = ''; // incident detail URL captured during the admin flow, reused by the resolution step
try {
  // ===== 1. login =====
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  check('login page renders', await page.locator('h1:has-text("ATLAS")').count() > 0);
  await shot(page, '01-login');

  await page.fill('input[type="email"]', 'boss@acme.test');
  await page.fill('input[type="password"]', 'DemoPass123');
  await page.click('button[type="submit"]');
  await page.waitForSelector('.stat .value', { timeout: 10000 });
  check('login lands on overview', page.url().endsWith('/'));
  const kpiCount = await page.locator('.stat .value').count();
  check('overview KPI tiles render', kpiCount >= 4, `${kpiCount} tiles`);
  await shot(page, '02-overview-dark');

  // charts present?
  check('trend chart svg renders', await page.locator('svg[aria-label*="Incident trend"]').count() > 0);

  // ===== 2. theme toggle =====
  await page.click('button[title="Toggle theme"]');
  await page.waitForTimeout(150);
  const theme = await page.getAttribute('html', 'data-theme');
  check('theme toggles to light', theme === 'light', `data-theme=${theme}`);
  await shot(page, '03-overview-light');
  await page.click('button[title="Toggle theme"]');
  await page.waitForTimeout(150);

  // ===== 3. report an incident =====
  await page.goto(`${BASE}/incidents`, { waitUntil: 'networkidle' });
  await page.click('button:has-text("Report incident")');
  const title = `E2E coolant pump failure ${Date.now().toString(36)}`;
  await page.fill('.modal input.input', title);
  await page.selectOption('.modal select', 'sev2');
  await page.fill('.modal textarea', 'Automated end-to-end verification incident.');
  await shot(page, '04-new-incident-modal');
  await page.click('.modal button.primary:has-text("Report incident")');
  await page.waitForSelector('.toast', { timeout: 8000 });
  check('incident created (toast)', (await page.locator('.toast').first().textContent()).includes('reported'));
  await page.waitForSelector(`tr:has-text("${title.slice(0, 24)}")`, { timeout: 8000 });
  check('incident appears in list', true);
  await shot(page, '05-incidents-list');

  // open the new incident
  await page.click(`tr:has-text("${title.slice(0, 24)}")`);
  await page.waitForSelector('.timeline li', { timeout: 8000 });
  check('incident detail + timeline render', await page.locator('.timeline li').count() >= 1);
  await shot(page, '06-incident-detail');

  // ===== 4. walk the state machine: acknowledged → investigating → mitigated =====
  for (const to of ['acknowledged', 'investigating', 'mitigated']) {
    await page.click(`button:has-text("Move to ${to}")`);
    await page.click('.modal button.primary:has-text("Confirm")');
    await page.waitForSelector(`.topbar .pill:has-text("${to}")`, { timeout: 8000 });
  }
  check('state machine walk ack→investigating→mitigated', true);
  await shot(page, '07-incident-mitigated');

  // SLA panel should show the pause now (mitigated pauses the clock)
  const pausedChip = await page.locator('.sla-chip.paused, .sla-chip').count();
  check('SLA chips render on detail', pausedChip >= 1, `${pausedChip} chips`);

  // ===== 5. create a work order from the incident =====
  await page.click('button:has-text("+ Work order")');
  await page.fill('.modal input.input', 'Replace coolant pump seal');
  await page.fill('.modal textarea.input', 'Isolate pump, replace mechanical seal, pressure test, restore.');
  await page.click('.modal button.primary:has-text("Create work order")');
  // wait for the *expected* toast — an earlier toast may still be on screen
  await page.waitForSelector('.toast:has-text("Work order")', { timeout: 8000 });
  check('work order created', true);
  await page.waitForTimeout(400);
  const woLink = page.locator(`.timeline a[href^="/workorders/"], table a[href^="/workorders/"]`).last();
  // navigate via the work orders table on the incident page
  incUrl = page.url(); // remember the incident so the resolution step can return deterministically
  const woRow = page.locator('table.data tbody tr').last();
  await woRow.click();
  await page.waitForURL(/\/workorders\//, { timeout: 8000 });
  check('navigated to work order detail', true);
  await shot(page, '08-workorder-detail');
  void woLink;

  // ===== 6. engineer recommendations + assignment =====
  await page.click('button:has-text("Suggest engineers")');
  await page.waitForSelector('text=deterministic scoring', { timeout: 8000 });
  const recCount = await page.locator('text=pts').count();
  check('recommendations render with scores', recCount >= 1, `${recCount} scored`);
  await shot(page, '09-recommendations');
  // Assign the seeded engineer Eva (eng1@acme.test) specifically: the completion
  // step below logs in as her, and separation of duties needs admin ≠ assignee.
  const evaCard = page.locator('div.panel').filter({ hasText: 'Eva Engineer' }).locator('button:has-text("Assign")').first();
  if (await evaCard.count() > 0) {
    await evaCard.click();
  } else {
    await page.click('button:has-text("Assign")'); // fall back to top-rated
  }
  await page.waitForSelector('.toast:has-text("Assigned")', { timeout: 8000 });
  check('engineer assigned', true);
  await page.waitForTimeout(300);

  // ===== 7. reserve parts (idempotency-keyed) =====
  await page.click('button:has-text("Reserve parts…")');
  await page.waitForSelector('.modal select[aria-label="Warehouse"]');
  await page.selectOption('.modal select[aria-label="Warehouse"]', target.warehouse_id);
  await page.selectOption('.modal select[aria-label="Product"]', target.product_id);
  await page.fill('.modal input[type="number"]', '2');
  await shot(page, '10-reserve-modal');
  await page.click('.modal button.primary:has-text("Reserve")');
  await page.waitForSelector('.toast:has-text("Parts reserved")', { timeout: 8000 });
  check('parts reserved', true);
  await page.waitForTimeout(300);
  const resRows = await page.locator('table.data tbody tr:has-text("active")').count();
  check('reservation listed as active', resRows >= 1, `${resRows} active rows`);
  await shot(page, '11-wo-reserved');
} catch (err) {
  check('admin flow completed', false, String(err).slice(0, 300));
  await shot(page, '99-failure-admin').catch(() => {});
}

// ===== 8. engineer completes the work (second context; also proves scoping) =====
const woUrl = page.url();
try {
  const engContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const engPage = await engContext.newPage();
  wireConsole(engPage, 'engineer');
  await engPage.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await engPage.fill('input[type="email"]', 'eng1@acme.test');
  await engPage.fill('input[type="password"]', 'DemoPass123');
  await engPage.click('button[type="submit"]');
  await engPage.waitForSelector('.rail', { timeout: 10000 }); // shell renders (engineer has no analytics:read → overview shows an error state by design)

  await engPage.goto(`${BASE}/workorders`, { waitUntil: 'networkidle' });
  await engPage.waitForSelector('.board-col', { timeout: 8000 });
  const cardMeta = await engPage.locator('.card-mini .cm-meta').allTextContents();
  const scopedOk = cardMeta.length >= 1 && cardMeta.every((t) => t.includes('Eva Engineer'));
  check('engineer board scoped to her assignments only', scopedOk, `${cardMeta.length} cards`);

  await engPage.goto(woUrl, { waitUntil: 'networkidle' });
  await engPage.waitForSelector('.panel-head h2:has-text("Checklist")', { timeout: 8000 });
  await engPage.click('button:has-text("Move to in progress")');
  await engPage.click('.modal button.primary:has-text("Confirm")');
  await engPage.waitForSelector('.topbar .pill:has-text("in progress")', { timeout: 8000 });
  check('engineer starts the work order', true);

  // checklist: tick every remaining step while the WO is still active
  const boxes = engPage.locator('.checklist input[type="checkbox"]:not(:checked)');
  const n = await boxes.count();
  for (let i = 0; i < n; i++) {
    await boxes.nth(0).click({ force: true }).catch(() => {});
    await engPage.waitForTimeout(150);
  }
  const remaining = await engPage.locator('.checklist input[type="checkbox"]:not(:checked)').count();
  check('checklist steps ticked by engineer', remaining === 0, `${n} steps, ${remaining} left`);

  await engPage.click('button:has-text("Move to completed")');
  await engPage.fill('.modal textarea.input', 'Seal replaced, pressure test held at 8 bar for 30 minutes.');
  await engPage.click('.modal button.primary:has-text("Confirm")');
  await engPage.waitForSelector('.topbar .pill:has-text("completed")', { timeout: 8000 });
  check('engineer completes with notes', true);
  await shot(engPage, '12-wo-completed-engineer');

  await engContext.close();

  // ===== 9. supervisor approves (separation of duties: admin ≠ assignee) =====
  await page.bringToFront();
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.topbar .pill:has-text("completed")', { timeout: 8000 });
  await page.click('button:has-text("Approve")');
  await page.click('.modal button.primary:has-text("Confirm")');
  await page.waitForSelector('.topbar .pill:has-text("approved")', { timeout: 8000 });
  check('supervisor approves completed work', true);
  await shot(page, '13-wo-approved');
} catch (err) {
  check('engineer/approval flow completed', false, String(err).slice(0, 300));
  await shot(page, '99-failure-engineer').catch(() => {});
}

// ===== 10. resolve + close the incident =====
try {
  await page.goto(incUrl, { waitUntil: 'networkidle' });
  await page.waitForSelector('.timeline li', { timeout: 8000 });
  await page.click('button:has-text("Move to resolved")');
  await page.fill('.modal textarea.input', 'Coolant pump seal replaced under WO; system restored to normal operation.');
  await page.click('.modal button.primary:has-text("Confirm")');
  await page.waitForSelector('.topbar .pill:has-text("resolved")', { timeout: 8000 });
  check('incident resolved with summary', true);
  await shot(page, '14-incident-resolved');

  await page.click('button:has-text("Move to closed")');
  await page.click('.modal button.primary:has-text("Confirm")');
  await page.waitForSelector('.topbar .pill:has-text("closed")', { timeout: 8000 });
  check('incident closed', true);
} catch (err) {
  check('resolution flow completed', false, String(err).slice(0, 300));
  await shot(page, '99-failure-resolution').catch(() => {});
}

// ===== 11. screen tour =====
const tour = [
  ['/workorders', '15-wo-board'],
  ['/schedule', '16-schedule'],
  ['/assets', '17-assets'],
  ['/inventory', '18-inventory'],
  ['/inventory/movements', '19-movements'],
  ['/sla', '20-sla'],
  ['/audit', '21-audit'],
  ['/admin', '22-admin'],
];
for (const [route, name] of tour) {
  try {
    await page.goto(`${BASE}${route}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(350);
    await shot(page, name);
    const broken = await page.locator('.state-box[role="alert"]').count();
    check(`screen ${route} renders`, broken === 0, broken ? 'error state visible' : '');
  } catch (err) {
    check(`screen ${route} renders`, false, String(err).slice(0, 160));
  }
}

// asset detail: select first asset in the tree
try {
  await page.goto(`${BASE}/assets`, { waitUntil: 'networkidle' });
  const assetBtn = page.locator('.tree-row').filter({ hasText: /S\d|pump|generator|chiller|boiler|panel|UPS|cooling/i }).first();
  await assetBtn.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(500);
  await shot(page, '23-asset-detail');
} catch { /* best effort */ }

// ===== 12. audit & summary =====
check('no console errors across the run', consoleErrors.length === 0,
  consoleErrors.slice(0, 5).join(' | ').slice(0, 300));

const shots = fs.readdirSync(shotsDir).sort();
console.log(`\nscreenshots (${shots.length}): ${shots.join(', ')}`);
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);

await browser.close();
shutdown();
process.exit(failures === 0 ? 0 : 1);