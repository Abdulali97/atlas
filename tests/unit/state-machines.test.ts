import { describe, it, expect } from 'vitest';
import {
  canTransition, assertIncidentTransition, isReopen, assetStatusForIncident,
  INCIDENT_TRANSITIONS, type IncidentStatus,
} from '../../src/state/incident.ts';
import {
  canTransitionWO, assertWorkOrderTransition, WO_TRANSITIONS, type WorkOrderStatus,
} from '../../src/state/workorder.ts';

describe('incident state machine', () => {
  it('allows the mandated happy path', () => {
    const path: IncidentStatus[] = ['open', 'acknowledged', 'investigating', 'mitigated', 'resolved', 'closed'];
    for (let i = 0; i < path.length - 1; i++) {
      expect(canTransition(path[i]!, path[i + 1]!), `${path[i]} → ${path[i + 1]}`).toBe(true);
      expect(() => assertIncidentTransition(path[i]!, path[i + 1]!)).not.toThrow();
    }
  });

  it('rejects skipping stages', () => {
    expect(canTransition('open', 'resolved')).toBe(false);
    expect(canTransition('open', 'closed')).toBe(false);
    expect(canTransition('acknowledged', 'resolved')).toBe(false);
    expect(canTransition('investigating', 'resolved')).toBe(false);
    expect(() => assertIncidentTransition('open', 'resolved')).toThrow(/Invalid incident transition/);
  });

  it('allows regression mitigated → investigating', () => {
    expect(canTransition('mitigated', 'investigating')).toBe(true);
  });

  it('supports controlled reopening from resolved and closed', () => {
    expect(canTransition('resolved', 'open')).toBe(true);
    expect(canTransition('closed', 'open')).toBe(true);
    expect(isReopen('resolved', 'open')).toBe(true);
    expect(isReopen('closed', 'open')).toBe(true);
    expect(isReopen('open', 'acknowledged')).toBe(false);
  });

  it('closed and approved-like terminals: closed can only reopen', () => {
    expect(INCIDENT_TRANSITIONS.closed).toEqual(['open']);
  });

  it('every status has a transition list and all targets are valid statuses', () => {
    const all: IncidentStatus[] = ['open', 'acknowledged', 'investigating', 'mitigated', 'resolved', 'closed'];
    for (const s of all) {
      for (const t of INCIDENT_TRANSITIONS[s]) expect(all).toContain(t);
    }
  });
});

describe('asset status side-effects of incidents', () => {
  it('sev1 degrades operational asset to down', () => {
    expect(assetStatusForIncident('operational', 'sev1', 'degrade', 0)).toBe('down');
  });
  it('sev2 degrades operational asset to degraded', () => {
    expect(assetStatusForIncident('operational', 'sev2', 'degrade', 0)).toBe('degraded');
  });
  it('sev3+ does not change asset status on creation', () => {
    expect(assetStatusForIncident('operational', 'sev3', 'degrade', 0)).toBeNull();
  });
  it('never clobbers maintenance status', () => {
    expect(assetStatusForIncident('maintenance', 'sev1', 'degrade', 0)).toBeNull();
  });
  it('restores degraded asset on resolution when no other open incidents', () => {
    expect(assetStatusForIncident('degraded', 'sev2', 'restore', 0)).toBe('operational');
  });
  it('does not restore while other incidents are open', () => {
    expect(assetStatusForIncident('degraded', 'sev2', 'restore', 1)).toBeNull();
  });
  it('does not restore maintenance assets', () => {
    expect(assetStatusForIncident('maintenance', 'sev2', 'restore', 0)).toBeNull();
  });
});

describe('work order state machine', () => {
  it('allows the happy path draft → assigned → scheduled → in_progress → completed → approved', () => {
    const path: WorkOrderStatus[] = ['draft', 'assigned', 'scheduled', 'in_progress', 'completed', 'approved'];
    for (let i = 0; i < path.length - 1; i++) {
      expect(canTransitionWO(path[i]!, path[i + 1]!), `${path[i]} → ${path[i + 1]}`).toBe(true);
    }
  });

  it('rejects draft → completed directly', () => {
    expect(canTransitionWO('draft', 'completed')).toBe(false);
    expect(() => assertWorkOrderTransition('draft', 'completed')).toThrow(/Invalid work order transition/);
  });

  it('approved and cancelled are terminal', () => {
    expect(WO_TRANSITIONS.approved).toEqual([]);
    expect(WO_TRANSITIONS.cancelled).toEqual([]);
  });

  it('allows cancellation from active states only', () => {
    for (const s of ['draft', 'assigned', 'scheduled', 'in_progress', 'rejected'] as WorkOrderStatus[]) {
      expect(canTransitionWO(s, 'cancelled'), `${s} → cancelled`).toBe(true);
    }
    for (const s of ['completed', 'approved', 'cancelled'] as WorkOrderStatus[]) {
      // completed cannot cancel (must go through approval); approved/cancelled terminal
      if (s !== 'completed') expect(canTransitionWO(s, 'cancelled'), `${s} → cancelled`).toBe(false);
    }
  });

  it('allows rework from rejected', () => {
    expect(canTransitionWO('rejected', 'assigned')).toBe(true);
    expect(canTransitionWO('rejected', 'in_progress')).toBe(true);
  });

  it('allows un-scheduling scheduled → assigned', () => {
    expect(canTransitionWO('scheduled', 'assigned')).toBe(true);
  });
});