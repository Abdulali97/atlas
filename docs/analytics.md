# ATLAS analytics — metric definitions

All metrics are computed live from application data in `src/services/analytics.ts`
(never from cached rollups), scoped to the caller's org, and exposed two ways:

- `GET /api/analytics/overview?from=…&to=…` — the whole bundle (KPI tiles + charts)
- `GET /api/analytics/export.csv?metric=…` — one metric as CSV

`from`/`to` are epoch-millisecond bounds; the UI defaults to the last 30 days.
"Open" incident states are `open, acknowledged, investigating, mitigated`.

## Metrics

### open_incidents — open incidents by severity
Count of incidents in open states, grouped `sev1…sev4`. Answers "what is burning
right now". CSV columns: `severity,count`.

### mta — mean time to acknowledge
`AVG(acknowledged_at − created_at)` in minutes over incidents **acknowledged inside
the range** (the range selects on `acknowledged_at`, not creation). Returns
`{count, avgMinutes}`; `avgMinutes` is `null` when nothing was acknowledged in range.

### mttr — mean time to resolve
`AVG(resolved_at − created_at)` in minutes over incidents **resolved inside the
range** (selection on `resolved_at`). Same shape as mta.

### sla — SLA compliance
Over incidents **created inside the range** that have an `incident_sla` row:
counts of `ack_state` met/breached/pending and `resolve_state` met/breached/
pending-or-paused, plus `ack_compliance_pct` and `resolve_compliance_pct`
(= met / total, one decimal). Paused clocks (incident mitigated, awaiting parts)
count as neither met nor breached — they are "pending" for reporting purposes
until the scan evaluates them.

### backlog — work order backlog
Counts by status over **all** work orders (not range-bound — backlog is a stock,
not a flow), plus:
- `overdue`: active WOs (`draft/assigned/scheduled/in_progress`) with `due_at < now`
- `active_avg_age_days`: mean age in days of `assigned/scheduled/in_progress` WOs

### engineers — engineer utilization
Per enabled engineer member of the org:
- `active`: WOs currently assigned/scheduled/in_progress
- `completed_in_range`: WOs **approved** with `decided_at` inside the range
- `avg_hours_to_complete`: mean `completed_at − started_at` in hours over approved
  WOs decided in range (null when none)

### inventory — inventory consumption
- `by_product`: top 20 products by consumed quantity in range
  (`SUM(−on_hand_delta)` over `reserve_consume` movements), with sku/name/unit
- `movements`: per movement kind in range: count and net `on_hand_delta`

### assets — asset availability
- `total_active`: assets with status ≠ `decommissioned`
- `operational`: assets with status = `operational`
- `availability_pct` = operational / total_active (one decimal; null when none)
- `by_status`, `by_region` breakdowns (region rollup excludes decommissioned)

Note: `degraded` assets count against availability — the metric answers "share of
the fleet in normal operation", not "share not down".

### trend — incident trend
Daily buckets for the last 30 days (UTC day keys): `created` count by
`created_at`, `resolved` count by `resolved_at`, zero-filled for empty days.
This is the overview line chart's source.

## CSV export

`GET /api/analytics/export.csv?metric=<key>` streams `text/csv` with a header row.
Keys: `open_incidents, mta, mttr, sla, backlog, engineers, inventory, assets, trend`.
Scalar metrics (mta/mttr) export a single row; list metrics export one row per
group. Audit CSV is separate: `GET /api/audit/export.csv` (same filters as the
audit list).

## Overview bundle

`GET /api/analytics/overview` returns all of the above under keys
`open_incidents_by_severity, mta, mttr, sla, work_order_backlog,
engineer_utilization, inventory_consumption, asset_availability, incident_trend`,
which is exactly what the Overview screen renders: KPI tiles (open incidents, mta,
mttr, ack compliance), trend line, SLA stacked bars, backlog and availability
bars, and the utilization table.