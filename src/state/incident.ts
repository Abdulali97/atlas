import { unprocessable } from '../errors.ts';

/**
 * Incident state machine (spec-mandated):
 *
 *   open → acknowledged → investigating → mitigated → resolved → closed
 *
 * Additional legal edges:
 *   - investigating → mitigated (already covered), mitigated → investigating (regression)
 *   - resolved → open  (controlled reopen)
 *   - closed   → open  (controlled reopen, requires justification)
 *
 * Everything else is rejected by assertTransition(). Transitions are only ever
 * performed inside a DB transaction that also writes the timeline event, so an
 * invalid transition cannot corrupt state.
 */
export const INCIDENT_STATUSES = ['open', 'acknowledged', 'investigating', 'mitigated', 'resolved', 'closed'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const INCIDENT_TRANSITIONS: Record<IncidentStatus, IncidentStatus[]> = {
  open: ['acknowledged', 'investigating'],
  acknowledged: ['investigating', 'mitigated'],
  investigating: ['mitigated'],
  mitigated: ['resolved', 'investigating'],
  resolved: ['closed', 'open'],
  closed: ['open'],
};

export function isIncidentStatus(v: unknown): v is IncidentStatus {
  return typeof v === 'string' && (INCIDENT_STATUSES as readonly string[]).includes(v);
}

export function canTransition(from: IncidentStatus, to: IncidentStatus): boolean {
  return INCIDENT_TRANSITIONS[from].includes(to);
}

export function assertIncidentTransition(from: IncidentStatus, to: IncidentStatus): void {
  if (!canTransition(from, to)) {
    throw unprocessable(
      `Invalid incident transition: ${from} → ${to}. Allowed: ${INCIDENT_TRANSITIONS[from].join(', ') || '(terminal)'}`,
      'invalid_transition',
      { from, to, allowed: INCIDENT_TRANSITIONS[from] },
    );
  }
}

/** Reopening requires a non-empty justification (controlled reopen policy). */
export function isReopen(from: IncidentStatus, to: IncidentStatus): boolean {
  return to === 'open' && from !== 'open';
}

export const OPEN_STATUSES: IncidentStatus[] = ['open', 'acknowledged', 'investigating', 'mitigated'];

export function isOpen(status: IncidentStatus): boolean {
  return OPEN_STATUSES.includes(status);
}

export const SEVERITIES = ['sev1', 'sev2', 'sev3', 'sev4'] as const;
export type Severity = (typeof SEVERITIES)[number];

export function isSeverity(v: unknown): v is Severity {
  return typeof v === 'string' && (SEVERITIES as readonly string[]).includes(v);
}

/** Side effects an incident status change must have on its primary asset. */
export function assetStatusForIncident(
  currentAssetStatus: string,
  severity: Severity,
  phase: 'degrade' | 'restore',
  otherOpenIncidents: number,
): string | null {
  if (phase === 'degrade') {
    if (currentAssetStatus !== 'operational') return null; // never clobber maintenance/down/etc.
    if (severity === 'sev1') return 'down';
    if (severity === 'sev2') return 'degraded';
    return null;
  }
  // restore: only auto-promote degraded/down back to operational when no
  // other open incidents reference the asset.
  if (otherOpenIncidents > 0) return null;
  if (currentAssetStatus === 'degraded' || currentAssetStatus === 'down') return 'operational';
  return null;
}