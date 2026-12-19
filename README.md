<p align="center">
  <img src="docs/icon.svg" width="84" alt="">
</p>

<h1 align="center">ATLAS: a test build by a local Qwen model</h1>
<p align="center"><strong>A field operations platform that Qwen4-35B-A3B wrote from a first-attempt brief on one 16 GB GPU.<br>Research output from a local AI coding benchmark, kept exactly as the model delivered it.</strong></p>
<p align="center">
  <a href="#about-this-test"><img src="https://img.shields.io/badge/status-research%20test-c2410c" alt="Status: research test"></a>
  <a href="https://github.com/Abdulali97/atlas/actions/workflows/test.yml"><img src="https://github.com/Abdulali97/atlas/actions/workflows/test.yml/badge.svg?branch=main" alt="Type checks, tests and browser checks"></a>
  <img src="https://img.shields.io/badge/written%20by-Qwen4--35B--A3B-e8a33d" alt="Written by Qwen4-35B-A3B">
  <img src="https://img.shields.io/badge/ran%20on-16%20GB%20GPU-e8a33d" alt="Ran on a 16 GB GPU">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-3b82f6" alt="MIT license"></a>
</p>

> [!IMPORTANT]
> **This is a test, not a product.** ATLAS is one result of a benchmark on how far a local coding agent can get on a single consumer GPU. The model wrote it in one session, and the code is kept exactly as delivered: nobody has fixed or hardened it, and the [known issues](#known-issues) are still in it. Run it, read it and compare it, but don’t use it for real operations.

ATLAS is a multi-tenant platform for organizations that maintain physical infrastructure. It tracks regions, sites and equipment, logs faults as incidents, dispatches engineers with work orders and reserves the spare parts they need. Every incident runs against acknowledgment and resolution deadlines, and every significant change lands in an audit log.

**A local model wrote all of it.** Qwen4-35B-A3B, an open-weight model, ran on one Radeon RX 9070 XT inside Claude Code and worked from a single brief of 2,045 words for 5 hours 48 minutes. Apart from one nudge to carry on, four minutes in, nobody intervened. It chose the stack within the brief’s preferences, designed the schema and wrote the server, the React interface, 161 tests and the documentation.

<p align="center">
  <a href="https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/"><strong>Read the article</strong></a> ·
  <a href="docs/brief.md"><strong>Read the brief</strong></a> ·
  <a href="#current-state"><strong>Current state</strong></a> ·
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

## About this test

This repository is one data point from a series of experiments on a single PC: a Radeon RX 9070 XT with 16 GB of video memory, a Ryzen 7 8700F and 32 GB of RAM. The first question was whether a useful coding agent could run on that hardware at all. Once one could, the question became how much it could build on its own. Each step below changed what was possible, with other models and settings tried in between.

| Date | Setup | Result |
| --- | --- | --- |
| 2026-09-24 | Gemma 4 26B, Windows | A chat at 16.7 tokens a second, with RAM about 95% full |
| 2026-10-25 | GPT-OSS 20B with Goose, Linux | Two commands, `pwd` and `ls` |
| 2026-11-20 | Qwen3.8 Flash Next Coder, Strata | A long chat at about 53 tokens a second, but no agent |
| 2026-12-14 | Qwen4, Ornith 1.5 and Inkling 2 | One portfolio page from each model |
| 2026-12-15 | Qwen4 in Claude Code, with Strata | A page in about 25 minutes, then a counter app |
| **2026-12-15** | **The same setup, one long session** | **ATLAS, this repository** |
| 2026-12-17 | Three versions of Qwen4 | Three Kanban boards, each with bugs |

**The brief is a first-attempt prompt.** It’s [published unchanged](docs/brief.md), exactly as the model received it, so the result shows what a first-draft specification gets from a local model rather than the best a tuned prompt could do. Anyone can give the same brief to another model, engine or harness and compare.

The first two runs of the brief ended early. The second lasted about two hours at 13 tokens a second. For the third, a change to the memory settings raised generation to 29 tokens a second, and that run produced this repository.

## Current state

The application and its tests are exactly what the model delivered, tagged [`as-delivered`](https://github.com/Abdulali97/atlas/tree/as-delivered). Everything added since sits around the code, not in it: this README, which replaces the agent’s own, the brief, screenshots, figures, a license and a workflow that reruns the agent’s tests on every push.

| Area | State | Tested by |
| --- | --- | --- |
| **Companies and roles** | Works in the demo | Only the agent’s own tenancy and permission tests |
| **Equipment** | Works in the demo | No tests cover dependencies or the loop check |
| **Incidents** | Works, but the timeline has four display faults | The agent’s state machine and lifecycle tests |
| **Work orders** | Works, including ranked engineer suggestions | The agent’s lifecycle, version-conflict and scoring tests |
| **Spare parts** | Works: a race for the last unit gave one reservation, kept after a restart | The agent’s tests and a later check |
| **Deadlines** | Works: each severity accepts an acknowledgment exactly on its deadline | The agent’s tests and a later check |
| **Overview** | Numbers and CSV export work, but 19 bars draw empty | Counts are tested, the drawn bars aren’t |
| **Audit log** | Works, except one wrong “before” value | The agent’s tests cover incidents, not users |
| **Live updates** | Implemented with server-sent events | Nothing |
| **Themes** | Light and dark | The agent’s browser test switches them |
| **Security** | Demo grade: scrypt passwords, CSRF tokens and a sign-in rate limit, but a hard-coded secret | The agent’s security and sign-in tests |

The 161 tests and 32 browser checks all pass, which shows the code does what its author tested, not that it’s correct. Eleven of the browser checks record a pass as soon as the steps before them finish, without checking a result, and nothing measures the drawn charts or the live update stream. [The article](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/#heading-nineteen-bars-zero-pixels) shows how the empty bars got past every test.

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

ATLAS came from the third run of the brief. The agent kept its plan and milestones in [`PROGRESS.md`](PROGRESS.md), recovered from it after each context compaction and finished with all of its own tests passing.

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

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/figures/agent-loop-dark.png">
  <img src="docs/figures/agent-loop-light.png" alt="One turn of the agent loop in five steps: the brief, Claude Code, Strata and Qwen4, tools on the PC, and the final report. Claude Code sends each request with the active history to a local address instead of Anthropic’s API. Strata runs the model across the GPU, RAM and storage. Claude Code runs each tool the model asks for and adds the output, until the model stops asking and writes its summary.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/figures/session-timeline-dark.png">
  <img src="docs/figures/session-timeline-light.png" alt="A timeline of the session in minutes after the brief. Server and database work runs from minute 13.5 to 310.7 and automated tests from 97.3 to 325. Three summaries take 8.5, 3.7 and 3.4 minutes. The React interface runs from minute 232.9 to 322.7, after the second summary. Docs and the final report fill minutes 328.1 to 348.1. At minute 326 the model reviewed its own screenshots and decided the faint bars were fine.">
</picture>

<sub>Both figures come from [the article](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/). Timeline spans run from the first to the last edit in each part of the project, so they overlap and include pauses.</sub>

Later checks held up the hardest parts. Two competing requests for the last spare part produced exactly one reservation, and the same order still held it after a restart. Every severity accepted an acknowledgment exactly on its deadline and recorded a breach one millisecond later. They also found what the agent’s tests missed, listed under [Known issues](#known-issues). The article covers each part in depth:

- [Building ATLAS from a single brief](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/#heading-building-atlas-from-a-single-brief): what the brief asked for and how the session went
- [Who got the last part?](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/#heading-who-got-the-last-part): the race for the last spare part and the restart
- [Nineteen bars, zero pixels](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/#heading-nineteen-bars-zero-pixels): the empty bars, and the one CSS rule that fixes them
- [An audit log that remembers the wrong thing](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/#heading-an-audit-log-that-remembers-the-wrong-thing): the wrong “before” value
- [The test that expired](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/#heading-the-test-that-expired): checking every deadline to the millisecond
- [What the compliance figure counts](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/#heading-what-the-compliance-figure-counts): a metric that can turn red before anyone is late
- [Prefix reuse and context compaction](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/#heading-prefix-reuse-and-context-compaction): how the session carried on through three compactions
- [Generation speed and memory placement](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/#heading-generation-speed-and-memory-placement): the memory change behind 29 tokens a second
- [Running Claude Code with a local model](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/#heading-running-claude-code-with-a-local-model): the setup, if you want to repeat the test

## What the agent saw

The agent wrote its own browser test, walked one incident from report to closure in Chrome and saved 23 screenshots along the way. They’re [kept unchanged](docs/agent-screenshots.md), in the dark theme it tested, and two of the known issues are visible in them.

<table>
  <tr>
    <td width="33%"><a href="docs/agent-screenshots.md#reporting-an-incident"><img src="docs/agent-screenshots/07-incident-mitigated.png" alt="The agent’s screenshot of incident INC-0017 after it was acknowledged, investigated and mitigated, with the resolution deadline paused"></a></td>
    <td width="33%"><a href="docs/agent-screenshots.md#dispatching-a-work-order"><img src="docs/agent-screenshots/09-recommendations.png" alt="The agent’s screenshot of two engineers ranked by score for work order WO-0027, with the reasons behind each score"></a></td>
    <td width="33%"><a href="docs/agent-screenshots.md#completing-the-work"><img src="docs/agent-screenshots/14-incident-resolved.png" alt="The agent’s screenshot of the resolved incident, whose timeline labels four work order changes as workorder created"></a></td>
  </tr>
  <tr>
    <td><sub>The incident mitigated, with its resolution deadline paused</sub></td>
    <td><sub>Engineers ranked, with the reason for every point</sub></td>
    <td><sub>Resolved, with four “workorder created” entries for one creation</sub></td>
  </tr>
</table>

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
- **A muddled incident timeline.** Four display faults, found while preparing this repository:
  - Every status change of a linked work order is recorded as `workorder_created` in `src/routes/workorders.ts`, so starting, completing and approving all show as “workorder created”.
  - Those entries link to “work order” without a number, because neither event stores one.
  - The first entry prints its raw JSON payload, because `client/src/pages/IncidentDetail.tsx` has no label for `created` events.
  - Escalations read “level undefined”: the server records the level as `to_level`, and the page reads `level`.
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
| See what the agent saw during its own test | [The agent’s screenshots](docs/agent-screenshots.md) |
| Get the code exactly as delivered | [The `as-delivered` release](https://github.com/Abdulali97/atlas/releases/tag/as-delivered) |
| Follow a request through the server | [Architecture](docs/architecture.md) |
| Look up a table and the rules it enforces | [Data model](docs/data-model.md) |
| Call the API | [API guide](docs/api.md) · [OpenAPI](docs/openapi.yaml) |
| Review the security controls and their limits | [Security](docs/security.md) |
| See how each metric is calculated | [Analytics](docs/analytics.md) |
| Read the agent’s milestones and bug-fix log | [PROGRESS.md](PROGRESS.md) |
| Read the whole experiment | [How far can a local coding agent go on an RX 9070 XT?](https://abdulali.dev/blog/local-ai-coding-models-16gb-gpu/) |

## License

[MIT](LICENSE). The code is machine-generated and comes without warranty, so read the [known issues](#known-issues) before reusing any of it.

The agent wrote the application, the tests, `PROGRESS.md` and the technical documents in `docs/` during the session. This README, the brief, the screen tour, the screenshots, the figures, the license and the test workflow were added afterwards with AI assistance, without changing the application. The agent’s own README is at the [`as-delivered`](https://github.com/Abdulali97/atlas/tree/as-delivered) tag.

<p align="center"><sub>A research test of a local AI model, not production software.</sub></p>
