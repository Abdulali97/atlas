# A tour of ATLAS

These are captures of ATLAS running on freshly seeded demo data, at 1440 × 900 in Chrome, signed in as the Acme Facilities administrator. Each image follows your GitHub theme. The links under it open either version at full size. The agent’s own screenshots from the session are [kept separately](agent-screenshots.md).

[Overview](#overview) · [Incidents](#incidents) · [Work orders](#work-order-board) · [Engineers](#engineer-suggestions) · [Spare parts](#reserving-a-part) · [Equipment](#equipment-and-dependencies) · [Deadlines](#deadlines) · [Governance](#audit-log) · [Back to the README](../README.md)

## Overview

The last 30 days at a glance: open incidents by severity, mean time to acknowledge and resolve, deadline compliance, the incident trend, the work order backlog, asset availability and engineer utilization. Each chart panel exports CSV. The backlog and availability bars are empty because of a [CSS bug](../README.md#known-issues).

<a href="screens/overview-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/overview-dark.png"><img src="screens/overview-light.png" alt="The operations overview with metric tiles, an incident trend chart, deadline compliance bars, the work order backlog, asset availability and engineer utilization"></picture></a>

<sub>[Dark](screens/overview-dark.png) · [Light](screens/overview-light.png)</sub>

## Incidents

The incident command center filters by status, severity and escalation, and shows whether each acknowledgment and resolution deadline is running, paused or breached.

<a href="screens/incidents-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/incidents-dark.png"><img src="screens/incidents-light.png" alt="A list of open incidents with severity, status, deadline states, asset, site and owner"></picture></a>

<sub>[Dark](screens/incidents-dark.png) · [Light](screens/incidents-light.png)</sub>

## Incident detail

Each incident keeps a timeline of every change, its deadlines, the affected assets, its owner and its work orders. This one missed both deadlines, so the background scan escalated it. The timeline’s “level undefined” is a [known issue](../README.md#known-issues).

<a href="screens/incident-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/incident-dark.png"><img src="screens/incident-light.png" alt="Incident INC-0009 with its timeline, breached deadlines, escalation level, details and a linked work order"></picture></a>

<sub>[Dark](screens/incident-dark.png) · [Light](screens/incident-light.png)</sub>

## Work order board

Work orders move from draft to approved. Each card shows its number, priority, engineer, incident and due date, and a table view sits one click away.

<a href="screens/board-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/board-dark.png"><img src="screens/board-light.png" alt="Work orders in columns for draft, assigned, scheduled, in progress, completed and approved"></picture></a>

<sub>[Dark](screens/board-dark.png) · [Light](screens/board-light.png)</sub>

## Engineer suggestions

**Suggest engineers** ranks the crew with deterministic scoring and lists every reason: missing skills, region, current workload, rota and leave.

<a href="screens/suggestions-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/suggestions-dark.png"><img src="screens/suggestions-light.png" alt="Work order WO-0004 with two engineers ranked by points and the factors behind each score"></picture></a>

<sub>[Dark](screens/suggestions-dark.png) · [Light](screens/suggestions-light.png)</sub>

## Reserving a part

A reservation takes stock from one warehouse. The server refuses any request that would take stock below zero, even when two arrive at once.

<a href="screens/reserve-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/reserve-dark.png"><img src="screens/reserve-light.png" alt="A dialog reserving two fuel filters from the main warehouse, with 55 available"></picture></a>

<sub>[Dark](screens/reserve-dark.png) · [Light](screens/reserve-light.png)</sub>

## Scheduling

Each engineer’s weekly availability, skills, time off and assigned work orders.

<a href="screens/schedule-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/schedule-dark.png"><img src="screens/schedule-light.png" alt="The crew list with Eva Engineer selected, showing her working days, skills and eleven assigned work orders"></picture></a>

<sub>[Dark](screens/schedule-dark.png) · [Light](screens/schedule-light.png)</sub>

## Equipment and dependencies

The asset explorer nests regions, sites, buildings and equipment. Generator 15 is degraded, and its dependency graph shows that UPS 16 depends on it.

<a href="screens/assets-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/assets-dark.png"><img src="screens/assets-light.png" alt="The asset tree with Generator 15 selected, its health and status, and a dependency graph linking it to UPS 16"></picture></a>

<sub>[Dark](screens/assets-dark.png) · [Light](screens/assets-light.png)</sub>

## Inventory

Stock for each product and warehouse, with on-hand, reserved and available counts, reorder points and open low-stock alerts.

<a href="screens/inventory-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/inventory-dark.png"><img src="screens/inventory-light.png" alt="The inventory table with five open low-stock alerts above it"></picture></a>

<sub>[Dark](screens/inventory-dark.png) · [Light](screens/inventory-light.png)</sub>

## Stock movements

The movement ledger keeps an unchangeable history of every stock change: receipts, reservations, consumptions and transfers.

<a href="screens/movements-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/movements-dark.png"><img src="screens/movements-light.png" alt="The movement ledger listing transfers, reservations and consumptions with their quantities and reasons"></picture></a>

<sub>[Dark](screens/movements-dark.png) · [Light](screens/movements-light.png)</sub>

## Deadlines

The deadline monitor counts breached, at-risk, paused and pending incidents and lists the acknowledgment, resolution and escalation policy for each severity.

<a href="screens/sla-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/sla-dark.png"><img src="screens/sla-light.png" alt="The deadline monitor with seven breached, one at risk, two paused and one pending incident, above the policy table"></picture></a>

<sub>[Dark](screens/sla-dark.png) · [Light](screens/sla-light.png)</sub>

## Audit log

Every significant change, with its actor, action, resource and request ID. Filter by action, resource type and date, or export CSV.

<a href="screens/audit-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/audit-dark.png"><img src="screens/audit-light.png" alt="The append-only audit log with filters and an export button"></picture></a>

<sub>[Dark](screens/audit-dark.png) · [Light](screens/audit-light.png)</sub>

## Organization and users

Members with their roles, regions, skills and active work orders, and the state of the background job queue.

<a href="screens/admin-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/admin-dark.png"><img src="screens/admin-light.png" alt="The organization page with member counts, the member table and the job queue totals"></picture></a>

<sub>[Dark](screens/admin-dark.png) · [Light](screens/admin-light.png)</sub>

## Sign in

The sign-in page lists the two demo companies and the shared demo password.

<a href="screens/login-dark.png"><picture><source media="(prefers-color-scheme: dark)" srcset="screens/login-dark.png"><img src="screens/login-light.png" alt="The ATLAS sign-in page with a note listing the demo accounts and password"></picture></a>

<sub>[Dark](screens/login-dark.png) · [Light](screens/login-light.png)</sub>
