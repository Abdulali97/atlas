import { describe, it, expect } from 'vitest';
import {
  evaluateBreaches, escalationLevel, deadlinesFor, applyStatusToSla, effectiveNow,
  type SlaState, type PolicyShape,
} from '../../src/sla/engine.ts';

const POLICY: PolicyShape = {
  ackMinutes: 15,
  resolveMinutes: 240,
  pauseAllowed: true,
  pauseOnStatus: 'mitigated',
  escalationMinutes: 60,
};

function state(over: Partial<SlaState> = {}): SlaState {
  return {
    ackDueAt: 1_000_000 + 15 * 60_000,
    resolveDueAt: 1_000_000 + 240 * 60_000,
    ackState: 'pending',
    resolveState: 'pending',
    pausedAccumMs: 0,
    pausedAt: null,
    ackAt: null,
    resolvedAt: null,
    ...over,
  };
}

describe('deadlinesFor', () => {
  it('computes absolute deadlines from creation time', () => {
    const d = deadlinesFor(1_000_000, POLICY);
    expect(d.ackDueAt).toBe(1_000_000 + 900_000);
    expect(d.resolveDueAt).toBe(1_000_000 + 14_400_000);
  });
});

describe('evaluateBreaches', () => {
  it('no breach before deadlines', () => {
    const ev = evaluateBreaches(state(), 1_000_000);
    expect(ev.ackBreached).toBe(false);
    expect(ev.resolveBreached).toBe(false);
    expect(ev.ackRemainingMs).toBe(900_000);
  });

  it('ack breach after ack deadline without acknowledgment', () => {
    const ev = evaluateBreaches(state(), 1_000_000 + 16 * 60_000);
    expect(ev.ackBreached).toBe(true);
    expect(ev.resolveBreached).toBe(false);
  });

  it('no ack breach once acknowledged', () => {
    const ev = evaluateBreaches(state({ ackAt: 1_000_000 + 5 * 60_000, ackState: 'met' }), 1_000_000 + 99 * 60_000);
    expect(ev.ackBreached).toBe(false);
  });

  it('resolve breach after resolve deadline without resolution', () => {
    const ev = evaluateBreaches(state(), 1_000_000 + 241 * 60_000);
    expect(ev.resolveBreached).toBe(true);
  });

  it('paused time does not count toward breaches', () => {
    // Paused at +10min; at wall clock +100min the effective clock is +10min.
    const s = state({ pausedAt: 1_000_000 + 10 * 60_000 });
    const ev = evaluateBreaches(s, 1_000_000 + 100 * 60_000);
    expect(ev.ackBreached).toBe(false); // effective now = +10min < +15min due
    expect(effectiveNow(s, 1_000_000 + 100 * 60_000)).toBe(1_000_000 + 10 * 60_000);
  });

  it('accumulated pause shifts the effective clock', () => {
    const s = state({ pausedAccumMs: 30 * 60_000 });
    // Wall +50min → effective +20min → ack (due +15) breached, resolve (due +240) not.
    const ev = evaluateBreaches(s, 1_000_000 + 50 * 60_000);
    expect(ev.ackBreached).toBe(true);
    expect(ev.resolveBreached).toBe(false);
  });
});

describe('applyStatusToSla pause/resume', () => {
  it('pauses when entering the pause status', () => {
    const s = applyStatusToSla(state(), 'mitigated', POLICY, 1_000_000 + 20 * 60_000);
    expect(s.pausedAt).toBe(1_000_000 + 20 * 60_000);
    expect(s.resolveState).toBe('paused');
  });

  it('does not pause when policy disallows', () => {
    const noPause = { ...POLICY, pauseAllowed: false };
    const s = applyStatusToSla(state(), 'mitigated', noPause, 1_000_000);
    expect(s.pausedAt).toBeNull();
    expect(s.resolveState).toBe('pending');
  });

  it('resuming accumulates paused time and un-pauses', () => {
    let s = applyStatusToSla(state(), 'mitigated', POLICY, 1_000_000);
    s = applyStatusToSla(s, 'resolved', POLICY, 1_000_000 + 50 * 60_000);
    expect(s.pausedAt).toBeNull();
    expect(s.pausedAccumMs).toBe(50 * 60_000);
    expect(s.resolveState).toBe('pending'); // back to pending, deadline shifted by 50min
  });

  it('double pause is a no-op', () => {
    let s = applyStatusToSla(state(), 'mitigated', POLICY, 1_000_000);
    s = applyStatusToSla(s, 'mitigated', POLICY, 1_000_000 + 10 * 60_000);
    expect(s.pausedAt).toBe(1_000_000);
  });
});

describe('escalationLevel', () => {
  it('level 0 when healthy', () => {
    expect(escalationLevel(state(), 1_000_000, POLICY.escalationMinutes * 60_000)).toBe(0);
  });

  it('level 1 when ack breached', () => {
    expect(escalationLevel(state(), 1_000_000 + 16 * 60_000, POLICY.escalationMinutes * 60_000)).toBe(1);
  });

  it('level 1 when the resolve deadline is within one escalation window', () => {
    // resolve due at +240min; escalation window 60min → at +210min remaining 30min < 60min
    const acked = state({ ackAt: 1_000_000 + 5 * 60_000, ackState: 'met' });
    expect(escalationLevel(acked, 1_000_000 + 210 * 60_000, POLICY.escalationMinutes * 60_000)).toBe(1);
    // ...but still 0 well before that (acknowledged, resolve far away)
    expect(escalationLevel(acked, 1_000_000 + 100 * 60_000, POLICY.escalationMinutes * 60_000)).toBe(0);
    // an unacknowledged incident past its ack deadline is level 1 even early on
    expect(escalationLevel(state(), 1_000_000 + 100 * 60_000, POLICY.escalationMinutes * 60_000)).toBe(1);
  });

  it('level 2 when resolve breached', () => {
    expect(escalationLevel(state(), 1_000_000 + 241 * 60_000, POLICY.escalationMinutes * 60_000)).toBe(2);
  });

  it('level 3 when resolve breached by more than one escalation window', () => {
    // escalation window 60min → breached by >60min
    expect(escalationLevel(state(), 1_000_000 + 240 * 60_000 + 61 * 60_000, POLICY.escalationMinutes * 60_000)).toBe(3);
  });

  it('paused incidents do not escalate beyond frozen state', () => {
    const s = state({ pausedAt: 1_000_000 + 16 * 60_000 });
    // effective clock frozen at +16min → ack breached → level 1 even at wall +10h
    expect(escalationLevel(s, 1_000_000 + 10 * 60 * 60_000, POLICY.escalationMinutes * 60_000)).toBe(1);
  });
});