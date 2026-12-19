# ATLAS — Autonomous Full-Stack Engineering Challenge

You are the lead software architect, senior full-stack engineer, database engineer, security engineer, UI/UX designer, QA engineer, and release engineer responsible for delivering ATLAS.

Your assignment is to independently design, implement, test, debug, and deliver a complete, functional software application.

This is an implementation task, not a planning exercise. Do not stop after generating an architecture, prototype, skeleton, or demonstration.

## 1. Product definition

ATLAS is a multi-tenant infrastructure and field operations management platform.

Organizations use ATLAS to manage infrastructure assets, monitor operational incidents, dispatch field engineers, allocate inventory, enforce service-level agreements, and understand operational performance.

Build a cohesive application with real database persistence, working business logic, authentication, authorization, transactions, background processing, and a professionally designed frontend.

## 2. Environment and autonomy

You are running locally through Claude Code and Strata using Qwen4-35B-A3B.

Hardware:
- Ryzen 7 8700F
- AMD RX 9070 XT, 16 GB VRAM
- 32 GB RAM
- Ubuntu Linux
- Up to 262,144 tokens of server context

Available development tools include Node.js 24, TypeScript, Python, Go, Rust, Git, Playwright CLI, Chrome, and TypeScript LSP.

Create the application in an `atlas/` subdirectory of the current workspace.

Keep dependencies and infrastructure reasonable. The inference engine is sharing system resources with your development tools.

Operating requirements:
- Work autonomously without routine clarification requests.
- Make reasonable architectural and product decisions independently.
- Use installed engineering and frontend-design skills where helpful.
- Inspect available tools and dependencies before selecting technology.
- Never modify system configuration, global agent settings, or security restrictions.
- Never use paid APIs or cloud inference.
- Never push to remote repositories.
- If network restrictions prevent dependency installation, report the exact missing dependency and command required from the operator. Continue unrelated work where possible.
- Do not bypass sandbox restrictions.
- Keep tool outputs concise and avoid unnecessarily reading entire repositories.
- Use direct execution for routine tasks. Reserve extensive reasoning for genuinely difficult architectural and debugging decisions.

## 3. Technology selection

Choose a maintainable architecture suitable for a single-machine deployment.

Preferred technologies:
- TypeScript frontend using React, Angular, or another justified framework.
- Go or TypeScript backend.
- PostgreSQL or SQLite with real transactions and database constraints.
- REST API with an OpenAPI specification.
- Server-sent events or WebSockets for real-time updates.

You may select alternatives when justified.

The application must run locally without Docker being mandatory, external infrastructure, paid services, or API credentials.

Favor a modular monolith over unnecessary microservices.

Document important architecture decisions.

## 4. Authentication and multi-tenancy

Implement:

- Organization registration or seeded organizations.
- Secure login and logout.
- Password hashing using an appropriate password-hashing algorithm.
- Session expiration and invalidation.
- Role-based access control.
- Organization membership management.
- Server-enforced tenant isolation.

Roles:
- Organization administrator
- Operations manager
- Dispatcher
- Field engineer
- Inventory manager
- Read-only auditor

Every protected resource must be scoped to its organization. Never trust a client-supplied organization ID without validating membership.

An authenticated user from organization A must not access organization B's data by guessing IDs, altering API requests, or modifying frontend state.

Provide at least two independent demo organizations.

## 5. Infrastructure asset management

Support hierarchical infrastructure:

- Regions
- Sites
- Buildings or facilities
- Equipment and infrastructure assets
- Asset dependencies

An asset includes an identifier, category, location, operational state, criticality, ownership, maintenance history, and related incidents.

Implement:

- Asset creation and editing.
- Search, filtering, and pagination.
- Asset dependency visualization.
- Asset maintenance history.
- Operational health indicators.
- Detection and rejection of circular asset dependencies.
- Asset status changes triggered by relevant incident workflows.

## 6. Incident management

Incidents must support severity levels, affected assets, ownership, timelines, comments, assignments, and escalation.

Implement an explicit state machine:

OPEN → ACKNOWLEDGED → INVESTIGATING → MITIGATED → RESOLVED → CLOSED

Support controlled reopening.

Enforce valid transitions in the backend. Invalid transitions must fail without corrupting data.

An incident can generate multiple related work orders.

Provide:
- Incident timeline.
- Severity classification.
- Incident ownership.
- Escalation status.
- Incident activity history.
- Resolution summaries.
- Real-time incident updates.

Implement duplicate incident detection using a reasonable, documented deterministic policy.

## 7. Work order management

Work orders represent actual operational tasks assigned to field engineers.

Implement:

- Assignment and reassignment.
- Priorities and due dates.
- Required skills.
- Required inventory.
- Scheduling.
- Checklists.
- Completion evidence.
- Supervisor approval.
- Cancellation.
- Status history.

Work order completion must depend on required checklist completion and applicable inventory rules.

Implement a state machine and enforce transitions server-side.

Prevent conflicting concurrent updates using optimistic concurrency control or an appropriate equivalent.

Implement an engineer assignment recommendation algorithm considering:

- Required skills.
- Existing workload.
- Availability.
- Region.
- Task priority.

The algorithm must produce explainable recommendations, not random selections.

## 8. Inventory management

This is a critical transactional subsystem.

Implement:

- Multiple warehouses.
- Inventory items and SKUs.
- Available, reserved, and consumed quantities.
- Inventory reservations linked to work orders.
- Transfers between warehouses.
- Reservation release.
- Inventory consumption.
- Immutable inventory movement history.
- Low-stock alerts.

Use an inventory ledger or another defensible transactional design.

Required invariants:

- Stock cannot become negative.
- Reservations cannot exceed available stock.
- Consuming a reservation cannot consume the same reservation twice.
- Releasing a reservation must restore availability correctly.
- Transfers must be atomic.
- Duplicate requests must not create duplicate inventory movements.

Implement idempotency keys where appropriate.

Explicitly test two concurrent requests attempting to reserve the final available item. Only one may succeed.

## 9. SLA and background jobs

Implement configurable SLA policies based on incident severity.

Track:

- Acknowledgment deadlines.
- Resolution deadlines.
- SLA breaches.
- Paused and resumed SLA time where permitted by policy.
- Escalation levels.

Implement a durable background job subsystem backed by the database.

Support:

- Scheduled execution.
- Retry policies.
- Exponential backoff.
- Idempotent processing.
- Failed-job records.
- Recovery of interrupted jobs after application restart.

Use an injectable clock or equivalent mechanism so time-dependent tests do not need to wait for real deadlines.

Do not simulate background processing using frontend timers.

## 10. Audit and reporting

Every significant state change must produce an audit event.

Record:

- Actor.
- Organization.
- Action.
- Resource.
- Timestamp.
- Relevant before-and-after information.
- Correlation or request identifier.

Audit records must not contain passwords, authentication secrets, or session tokens.

Provide operational analytics:

- Open incidents by severity.
- Mean time to acknowledge.
- Mean time to resolve.
- SLA compliance.
- Work order backlog.
- Engineer utilization.
- Inventory consumption.
- Asset availability.

Calculate analytics from actual application data. Clearly define each metric.

Support filtering and CSV export.

## 11. Frontend design

Build a polished, original enterprise operations interface.

Do not produce a generic template dashboard filled with placeholder cards.

Design an interface suitable for an operations control center with substantial information density and clear visual hierarchy.

Required screens:

- Authentication.
- Operations overview.
- Incident command center.
- Incident details and timeline.
- Work order board and detail view.
- Engineer scheduling and assignment.
- Asset explorer and dependency visualization.
- Warehouse inventory.
- Inventory movement history.
- SLA monitoring.
- Audit explorer.
- Organization and user management.

Include:

- Responsive layouts.
- Dark and light themes.
- Keyboard accessibility.
- Useful loading states.
- Empty states.
- Error recovery.
- Confirmation for consequential user actions.
- Accessible forms.
- Search and filters.
- Meaningful charts based on real data.
- Consistent interaction patterns.

Every visible primary action must perform its actual intended function.

## 12. Security and reliability

Implement and verify:

- Server-side authorization.
- Input validation.
- Safe database queries.
- Appropriate session and cookie security.
- CSRF protection where applicable.
- Authentication rate limiting.
- Safe error responses.
- Request identifiers.
- Transaction integrity.
- Tenant isolation.
- Concurrency handling.
- Idempotency.
- Protection against mass assignment.
- Sensitive-data redaction.
- Graceful shutdown.

Do not claim that the application is production secure merely because these controls exist. Document residual security risks and deployment requirements.

## 13. Testing requirements

Build a meaningful automated test suite using real application behavior.

Include:

### Unit tests
Business rules, state machines, SLA calculations, scheduling logic, and input validation.

### Integration tests
Database persistence, authentication, authorization, transactions, audit events, and job processing.

### Concurrency tests
Competing inventory reservations, conflicting work order updates, duplicate requests, and repeated job execution.

### Security tests
Cross-tenant access attempts, unauthorized role actions, invalid state transitions, malicious inputs, and expired sessions.

### End-to-end browser tests
Login, incident creation, work order generation, engineer assignment, inventory reservation, task completion, and incident resolution.

Test persistence across application restarts.

Use real databases for integration tests rather than mocking every subsystem.

Our current Playwright CLI browser sessions only persist within a single sandboxed Bash call. Keep browser open, interactions, screenshots, and close within one call where necessary. Start and stop the local application server within the same call if sandbox lifecycle requires it.

Alternatively, use self-contained Playwright test scripts.

Only browse controlled localhost application pages. Never use the browser with its internal sandbox disabled to access untrusted websites.

Capture screenshots of important screens and visually inspect them if the available tools support image inspection.

If any test is blocked by the environment, distinguish that from an application failure. Never fabricate passing results.

## 14. Demo data

Create deterministic, realistic seed data for two organizations, including:

- 10 or more users with different roles.
- Multiple regions and sites.
- At least 50 assets.
- At least 30 incidents.
- At least 50 work orders.
- Multiple warehouses.
- At least 30 inventory products.
- Historical audit records.
- Completed and breached SLA examples.

Provide documented local-only demo credentials.

The seed operation must be reproducible and must not accidentally duplicate data.

## 15. Engineering deliverables

Deliver:

- Complete source code.
- Database schema and migrations.
- Reproducible seed scripts.
- Automated tests.
- API documentation.
- Architecture documentation.
- Data model documentation.
- Security considerations.
- Installation and startup instructions.
- Development and testing commands.
- Browser screenshots.
- Known limitations.
- Local Git history with meaningful commits.

Provide simple commands for setup, starting the application, resetting demo data, and running tests.

## 16. Execution strategy

Maintain a concise implementation plan and a persistent progress document.

Implement vertical slices that work end to end rather than generating disconnected layers.

Recommended progression:

1. Architecture, repository structure, database, and development environment.
2. Authentication, authorization, and tenant isolation.
3. Assets and incident workflows.
4. Work orders and dispatch.
5. Transactional inventory.
6. SLA processing and durable jobs.
7. Audit, reporting, and real-time updates.
8. Complete frontend experience.
9. Automated security and reliability testing.
10. Browser verification and final integration.

Continuously build and test.

When a test fails, investigate the root cause, repair the implementation, and rerun the test.

Do not remove assertions, weaken requirements, fake implementations, or hide failures to make the test suite pass.

If context compaction or session interruption occurs, recover using the project documentation and current repository state.

## 17. Definition of done

The assignment is complete only when:

- The application starts successfully.
- Users can log in with different roles.
- Both organizations remain isolated.
- All core workflows operate end to end.
- Transactions preserve data integrity.
- Background jobs actually execute.
- Data persists across restarts.
- Primary UI actions are functional.
- Automated tests have been executed.
- Browser testing has been attempted and its actual results recorded.
- Setup instructions are reproducible.
- Remaining failures and limitations are honestly documented.

Do not confuse generated code with verified working software.

## 18. Final engineering report

When finished, provide a report containing:

- What was implemented.
- Technology and architecture decisions.
- Repository structure.
- Exact setup and startup commands.
- Demo credentials.
- Tests executed and their actual results.
- Build, lint, and type-check results.
- Screenshots and their paths.
- Security controls implemented.
- Bugs discovered and corrected.
- Unimplemented or incomplete functionality.
- Environmental blockers.
- Remaining technical debt.
- An honest assessment of application readiness.

Do not stop prematurely because the code looks complete.

Begin implementation now. You own the engineering decisions and are responsible for delivering a functioning product.