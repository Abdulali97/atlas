<p align="center">
  <img src="docs/icon.svg" width="84" alt="">
</p>

<h1 align="center">ATLAS</h1>
<p align="center"><strong>A field operations platform that a local coding agent built from one brief.</strong></p>
<p align="center">
  <a href="https://github.com/Abdulali97/atlas/actions/workflows/test.yml"><img src="https://github.com/Abdulali97/atlas/actions/workflows/test.yml/badge.svg?branch=main" alt="Type checks, tests and browser checks"></a>
  <img src="https://img.shields.io/badge/Node.js-24%2B-e8a33d" alt="Node.js 24 or newer">
  <img src="https://img.shields.io/badge/written%20by-Qwen4--35B--A3B-e8a33d" alt="Written by Qwen4-35B-A3B">
  <img src="https://img.shields.io/badge/ran%20on-16%20GB%20GPU-e8a33d" alt="Ran on a 16 GB GPU">
</p>

ATLAS is a multi-tenant platform for organizations that maintain physical infrastructure. It tracks regions, sites and equipment, logs faults as incidents, dispatches engineers with work orders and reserves the spare parts they need. Every incident runs against acknowledgment and resolution deadlines, and every significant change lands in an audit log.

**A local AI agent wrote all of it.** Qwen4-35B-A3B, an open-weight model, ran on one Radeon RX 9070 XT inside Claude Code and worked from a single brief of about 2,000 words for 5 hours 48 minutes. Apart from one nudge to carry on, four minutes in, nobody intervened. It chose the stack within the brief’s preferences, designed the schema and wrote the server, the React interface, 161 tests and the documentation. The application code here is exactly what it delivered.

<p align="center">
  <a href="https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/"><strong>Read the story</strong></a> ·
  <a href="docs/brief.md"><strong>Read the brief</strong></a> ·
  <a href="#run-it-locally"><strong>Run it locally</strong></a> ·
  <a href="docs/tour.md"><strong>See all screens</strong></a> ·
  <a href="#known-issues"><strong>Known issues</strong></a>
</p>

<a href="docs/tour.md#overview">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screens/overview-dark.png">
    <img src="docs/screens/overview-light.png" alt="ATLAS operations overview with open incidents by severity, response times, an incident trend chart, deadline compliance, the work order backlog, asset availability and engineer utilization">
  </picture>
</a>

## What it does

- **Two companies, six roles.** Acme Facilities and Globex Energy share one server and never see each other’s data. Administrators, operations managers, dispatchers, engineers, inventory managers and read-only auditors each get their own permissions.
- **Equipment.** Regions, sites, buildings and equipment, with dependencies between assets and a check that rejects loops.
- **Incidents.** Six states from open to closed, reopening with a justification, duplicate detection, escalation and a timeline of every change.
- **Work orders.** Checklists, evidence, approval by someone other than the assignee and protection against two people saving at once. Engineer suggestions come ranked, with reasons such as skills, region, workload, rota and leave.
- **Spare parts.** Warehouses, a stock ledger, reservations and transfers that never take stock below zero, low-stock alerts and requests that are safe to retry.
- **Deadlines.** Acknowledgment and resolution targets for each severity, paused while an incident is mitigated. Background jobs detect breaches and escalate, and they survive a restart.
- **Records.** An audit entry for every significant change, operational metrics with CSV export, live updates and light and dark themes.

## Screens

| Incidents | Engineer suggestions |
| --- | --- |
| <a href="docs/tour.md#incidents"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screens/incidents-dark.png"><img src="docs/screens/incidents-light.png" alt="Incident list with severity, status, owner and the state of each deadline"></picture></a> | <a href="docs/tour.md#engineer-suggestions"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screens/suggestions-dark.png"><img src="docs/screens/suggestions-light.png" alt="A work order with two engineers ranked by score and the reasons behind each score"></picture></a> |

| Reserving a part | Work order board |
| --- | --- |
| <a href="docs/tour.md#reserving-a-part"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screens/reserve-dark.png"><img src="docs/screens/reserve-light.png" alt="A dialog reserving two fuel filters from the main warehouse, with 55 available"></picture></a> | <a href="docs/tour.md#work-order-board"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screens/board-dark.png"><img src="docs/screens/board-light.png" alt="Work orders in columns from draft to approved, each card showing priority, engineer and due date"></picture></a> |

| Deadlines | Equipment and dependencies |
| --- | --- |
| <a href="docs/tour.md#deadlines"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screens/sla-dark.png"><img src="docs/screens/sla-light.png" alt="The deadline monitor with seven breached, one at risk, two paused and one pending incident"></picture></a> | <a href="docs/tour.md#equipment-and-dependencies"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screens/assets-dark.png"><img src="docs/screens/assets-light.png" alt="The asset tree with Generator 15 selected and a dependency graph showing that UPS 16 depends on it"></picture></a> |

All screenshots use the demo data and follow your GitHub theme. [Browse all 14 screens in both themes →](docs/tour.md)

## How it was built

ATLAS was the third attempt. The first two ended early. The agent kept its plan and milestones in [`PROGRESS.md`](PROGRESS.md), recovered from it after each context compaction and finished with all of its own tests passing.

| Part | The third ATLAS run |
| --- | --- |
| **Model** | Qwen4-35B-A3B, Unsloth’s UD-Q5_K_XL file |
| **Engine** | [Strata](https://github.com/Niko1221/Strata) 0.1.79, with a context window of 262,144 tokens |
| **Harness** | Claude Code, pointed at the local engine instead of Anthropic’s API |
| **Hardware** | Radeon RX 9070 XT with 16 GB of video memory, Ryzen 7 8700F, 32 GB of RAM |
| **Input** | [One brief](docs/brief.md) of 2,045 words, and one nudge to carry on |
| **Session** | 5 hours 48 minutes, 523,108 generated tokens at 29 a second and three compactions |
| **Tool calls** | 748: 319 shell commands, 267 edits, 114 file writes and 48 others |
| **Result** | 99 files, about 14,300 lines of TypeScript, CSS and SQL, 161 tests and 32 browser checks |

Later checks held up the hardest parts. Two competing requests for the last spare part produced exactly one reservation, and the same order still held it after a restart. Every severity accepted an acknowledgment exactly on its deadline and recorded a breach one millisecond later. They also found what the agent’s tests missed, listed under [Known issues](#known-issues). [The article](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/) covers the session timeline, the inference performance and every check.

## How it fits together

One Node.js process serves the API and the interface. SQLite holds the data, the background job queue and the audit log, so queued jobs are stored with the data rather than in memory. Writes that mustn’t race take SQLite’s write lock up front (`BEGIN IMMEDIATE`), and deadline logic reads a clock that tests can move forward.

```mermaid
flowchart TB
  accTitle: ATLAS runs as one Node.js process with a single SQLite database
  B[Browser: React interface] -->|HTTP with a CSRF token| A[Fastify API: sessions, roles, validation]
  A --> S[Services and state machines]
  C[Movable clock] --> S
  C --> W[Job worker: deadline scans and retries]
  S --> D[(SQLite: data, jobs and audit log)]
  W --> D
  S --> E[Live updates as server-sent events]
  E --> B
```

| Layer | Choice |
| --- | --- |
| Runtime | Node.js 24, which runs the server’s TypeScript directly with no build step |
| Server | Fastify 5, the built-in `node:sqlite` in WAL mode and zod validation |
| Interface | React 19, Vite 7 and React Router 7, with hand-drawn SVG charts and no UI kit |
| Live updates | Server-sent events, scoped to each user’s permissions |
| Tests | Vitest for unit, integration, concurrency and security tests, and playwright-core with Chrome for the browser run |

## Run it locally

You need Node.js 24 or newer.

```bash
git clone https://github.com/Abdulali97/atlas.git
cd atlas
npm ci
npm run build   # bundle the interface into client/dist
npm run reset   # create data/atlas.db with the demo data
npm start       # serve everything on http://127.0.0.1:3000
```

Open http://127.0.0.1:3000 and sign in with any demo account. They all use the password `DemoPass123`, which is meant for local demos only.

| Role | Acme Facilities | Globex Energy |
| --- | --- | --- |
| Administrator | `boss@acme.test` | `boss@globex.test` |
| Operations manager | `ops@acme.test` | `ops@globex.test` |
| Dispatcher | `dispatch@acme.test` | `dispatch@globex.test` |
| Engineer | `eng1@acme.test`, `eng2@acme.test` | `eng1@globex.test`, `eng2@globex.test` |
| Inventory manager | `inv@acme.test` | `inv@globex.test` |
| Auditor | `audit@acme.test` | `audit@globex.test` |

Engineers see only their own work orders, and auditors can read but not change anything. Sign in to both companies in separate browser profiles to see that neither can reach the other’s data.

## Demo data

The seed is deterministic, and its timestamps are offsets from the moment you run it, so deadlines, breaches and ages look the same whenever you seed. `npm run seed` reapplies it without duplicating rows, and `npm run reset` starts from an empty database.

| Data | Each company gets |
| --- | --- |
| **Places** | 3 regions, 6 sites and 6 buildings |
| **Equipment** | 30 assets, some of them depending on others |
| **Incidents** | 16 across four severities, with breached, at-risk and paused deadlines |
| **Work orders** | 26 in every state from draft to approved, including rejected and cancelled |
| **Spare parts** | 16 products in 2 warehouses, with low-stock alerts |
| **People** | 7 users in six roles, with skills, rotas and leave |
| **History** | Past audit entries for every kind of change |

That makes 60 assets, 32 incidents, 52 work orders, 32 products and 14 users in all.

## Known issues

The code is kept exactly as the agent delivered it, so these are unfixed. The agent’s own tests didn’t catch any of them.

- **Empty chart bars.** The backlog and availability bars on the overview are empty tracks. Each fill is an empty inline `span`, and CSS width doesn’t apply to inline elements. With `display: block`, all 19 bars draw at their intended width.
- **A wrong “before” value.** When an administrator disables a user, the audit entry says the user was already disabled. In `src/routes/admin.ts` the handler reads the previous value after the update.
- **“level undefined” in incident timelines.** The server records an escalation’s level as `to_level`, and `client/src/pages/IncidentDetail.tsx` reads `level`. This one was found while capturing the screenshots.
- **What compliance counts.** Acknowledgment compliance divides timely acknowledgments by every tracked incident, including those still within their deadline, so it can drop before anyone is late. The brief doesn’t define the metric, so this is a choice rather than a bug.
- **Not production software.** The cookie-signing secret is hard-coded in `src/app.ts`, and the demo accounts share a documented password. Only the agent’s own tests cover the separation between companies, and nobody has tested a crash in the middle of a write.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the server and restart it when files change |
| `npm run build` | Build the interface into `client/dist` |
| `npm start` | Serve the API and the built interface in production mode |
| `npm run seed` | Apply the demo data without duplicating rows |
| `npm run reset` | Delete the database and seed it from scratch |
| `npm test` | Run the 161 unit, integration, concurrency and security tests |
| `npm run e2e` | Run the 32 browser checks in Chrome and save 23 screenshots to `tests/e2e/screenshots/` |
| `npm run typecheck` | Type-check the server and the interface |
| `node scripts/race-and-restart.ts` | Race two requests for the last part in stock, then restart the server and check what persisted |
| `bash scripts/verify-seed.sh` | Check the demo data and that the demo accounts can sign in |

The browser checks need a seeded database and Chrome at `/usr/bin/google-chrome`. Set `CHROME_PATH` to use another Chrome.

Settings come from environment variables, all optional:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT`, `HOST` | `3000`, `127.0.0.1` | Where the server listens |
| `ATLAS_DB` | `data/atlas.db` | The SQLite database file |
| `ATLAS_SESSION_TTL_MS` | 8 hours | How long a session can last |
| `ATLAS_IDLE_TTL_MS` | 1 hour | How long a session can sit idle |
| `ATLAS_LOGIN_WINDOW_MS`, `ATLAS_LOGIN_MAX` | 5 minutes, 10 | The sign-in rate limit |
| `ATLAS_JOB_POLL_MS`, `ATLAS_JOB_STALE_MS` | 1 second, 1 minute | How often workers poll for jobs, and when a claimed job counts as stale |
| `NODE_ENV` | `development` | `production`, which `npm start` sets, marks the session cookie Secure |

## Find your way around

| I want to… | Start here |
| --- | --- |
| Read what the agent was asked to build | [The brief](docs/brief.md) |
| See every screen in both themes | [Screen tour](docs/tour.md) |
| Follow a request through the server | [Architecture](docs/architecture.md) |
| Look up a table and the rules it enforces | [Data model](docs/data-model.md) |
| Call the API | [API guide](docs/api.md) · [OpenAPI](docs/openapi.yaml) |
| Review the security controls and their limits | [Security](docs/security.md) |
| See how each metric is calculated | [Analytics](docs/analytics.md) |
| Read the agent’s milestones and bug-fix log | [PROGRESS.md](PROGRESS.md) |
| Read the whole experiment | [How far can a local coding agent go on an RX 9070 XT?](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/) |

The agent wrote the code, the tests, `PROGRESS.md` and the other documents in `docs/` during the session. This README, the brief, the screen tour, the screenshots and the test workflow were added afterwards with AI assistance, without changing the application. The agent’s own README is at [the delivered commit](https://github.com/Abdulali97/atlas/tree/2abaac4b64a7dced3173f0c414e6768ff8c21220).

<p align="center"><sub>An experiment in local AI, not production software.</sub></p>
