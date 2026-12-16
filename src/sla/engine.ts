/**
 * SLA computation engine — pure functions, fully unit-testable with an
 * injectable "now".
 *
 * Deadlines are absolute timestamps derived from the incident creation time
 * and the org's policy for its severity:
 *   ack_due_at     = created_at + ack_minutes
 *   resolve_due_at = created_at + resolve_minutes
 *
 * Pause model (when policy.pause_allowed and incident status == policy.pause_on_status):
 *   While paused, elapsed time does not count toward deadlines. Paused time is
 *   accumulated in paused_accum_ms; the *effective* clock is
 *     effectiveNow = now - paused_accum_ms - (pausedAt ? now - pausedAt : 0)
 *   and breaches are evaluated against effectiveNow. Resuming shifts the
 *   deadlines forward by the paused duration (implemented by adding the pause
 *   delta to paused_accum_ms and clearing pausedAt).
 */

export interface SlaState {
  ackDueAt: number;
  resolveDueAt: number;
  ackState: 'pending' | 'met' | 'breached';
  resolveState: 'pending' | 'met' | 'breached' | 'paused';
  pausedAccumMs: number;
  pausedAt: number | null;
  ackAt: number | null;
  resolvedAt: number | null;
}

export function effectiveNow(state: SlaState, now: number): number {
  const pauseRunning = state.pausedAt !== null ? now - state.pausedAt : 0;
  return now - state.pausedAccumMs - pauseRunning;
}

export interface BreachEvaluation {
  ackBreached: boolean;
  resolveBreached: boolean;
  ackRemainingMs: number;   // negative when breached
  resolveRemainingMs: number;
}

export function evaluateBreaches(state: SlaState, now: number): BreachEvaluation {
  const eNow = effectiveNow(state, now);
  // An explicitly breached state stays breached (used when callers pre-mark a
  // breach); 'pending' + past-due + never-acknowledged is a live breach.
  const ackBreached = state.ackState === 'breached' ||
    (state.ackState === 'pending' && state.ackAt === null && eNow > state.ackDueAt);
  const resolveBreached =
    state.resolveState !== 'met' && state.resolvedAt === null && eNow > state.resolveDueAt;
  return {
    ackBreached,
    resolveBreached,
    ackRemainingMs: state.ackDueAt - eNow,
    resolveRemainingMs: state.resolveDueAt - eNow,
  };
}

/**
 * Escalation levels (documented policy):
 *   0 — healthy
 *   1 — ack breached, or the resolve deadline is within one escalation window
 *   2 — resolve deadline breached
 *   3 — resolve breached AND more than one escalation window past due
 */
export function escalationLevel(state: SlaState, now: number, escalationWindowMs: number): number {
  const { ackBreached, resolveBreached, resolveRemainingMs } = evaluateBreaches(state, now);
  if (resolveBreached) {
    const overdue = -resolveRemainingMs;
    return overdue > escalationWindowMs ? 3 : 2;
  }
  if (ackBreached) return 1;
  if (resolveRemainingMs < escalationWindowMs) return 1; // resolve deadline approaching
  return 0;
}

export interface PolicyShape {
  ackMinutes: number;
  resolveMinutes: number;
  pauseAllowed: boolean;
  pauseOnStatus: string;
  escalationMinutes: number;
}

export function deadlinesFor(createdAt: number, policy: PolicyShape): { ackDueAt: number; resolveDueAt: number } {
  return {
    ackDueAt: createdAt + policy.ackMinutes * 60_000,
    resolveDueAt: createdAt + policy.resolveMinutes * 60_000,
  };
}

/**
 * Apply a status change to SLA state: pause when entering the pause status
 * (if policy allows), resume when leaving it. Returns the updated state.
 */
export function applyStatusToSla(
  state: SlaState,
  status: string,
  policy: PolicyShape,
  now: number,
): SlaState {
  const next = { ...state };
  const shouldPause = policy.pauseAllowed && status === policy.pauseOnStatus;
  if (shouldPause && next.pausedAt === null) {
    next.pausedAt = now;
    if (next.resolveState === 'pending') next.resolveState = 'paused';
  } else if (!shouldPause && next.pausedAt !== null) {
    const pausedFor = now - next.pausedAt;
    next.pausedAccumMs += pausedFor;
    next.pausedAt = null;
    if (next.resolveState === 'paused') next.resolveState = 'pending';
  }
  return next;
}

export function onAcknowledge(state: SlaState, now: number, ackState: SlaState['ackState']): SlaState {
  return { ...state, ackAt: now, ackState };
}

export function onResolve(state: SlaState, now: number, resolveState: SlaState['resolveState']): SlaState {
  return { ...state, resolvedAt: now, resolveState };
}