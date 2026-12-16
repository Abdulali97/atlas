import { describe, it, expect } from 'vitest';
import { recommendEngineers, scoreCandidate, type CandidateInput, type TaskInput } from '../../src/services/recommend.ts';

const NOW = 1_700_000_000_000;
// A Wednesday
const WEDNESDAY = new Date(NOW).getDay();

function candidate(over: Partial<CandidateInput> = {}): CandidateInput {
  return {
    userId: 'usr_x',
    name: 'Engineer X',
    skills: [],
    homeRegionId: null,
    availableWeekdays: [0, 1, 2, 3, 4, 5, 6],
    onLeaveUntil: null,
    activeWorkOrders: [],
    completedLast30d: 0,
    ...over,
  };
}

const baseTask: TaskInput = {
  requiredSkills: ['electrical'],
  regionId: 'reg_1',
  priority: 'high',
  scheduledDate: NOW,
  now: NOW,
};

describe('engineer recommendation scoring', () => {
  it('prefers the candidate with the required skill', () => {
    const skilled = candidate({ userId: 'u_skilled', skills: [{ skill: 'electrical', level: 4 }] });
    const unskilled = candidate({ userId: 'u_unskilled', skills: [] });
    const recs = recommendEngineers([unskilled, skilled], baseTask);
    expect(recs[0]!.userId).toBe('u_skilled');
    expect(scoreCandidate(skilled, baseTask).score).toBeGreaterThan(scoreCandidate(unskilled, baseTask).score);
  });

  it('higher proficiency scores higher', () => {
    const low = candidate({ skills: [{ skill: 'electrical', level: 1 }] });
    const high = candidate({ skills: [{ skill: 'electrical', level: 5 }] });
    expect(scoreCandidate(high, baseTask).score).toBeGreaterThan(scoreCandidate(low, baseTask).score);
  });

  it('region affinity breaks skill ties', () => {
    const local = candidate({ skills: [{ skill: 'electrical', level: 3 }], homeRegionId: 'reg_1' });
    const remote = candidate({ userId: 'u_remote', skills: [{ skill: 'electrical', level: 3 }], homeRegionId: 'reg_2' });
    const recs = recommendEngineers([remote, local], baseTask);
    expect(recs[0]!.userId).toBe(local.userId);
    expect(recs[0]!.factors.some((f) => f.name === 'region' && f.points > 0)).toBe(true);
  });

  it('heavy workload is penalized', () => {
    const fresh = candidate({});
    const busy = candidate({
      activeWorkOrders: [
        { priority: 'urgent', dueAt: null },
        { priority: 'high', dueAt: null },
        { priority: 'medium', dueAt: null },
      ],
    });
    expect(scoreCandidate(fresh, baseTask).score).toBeGreaterThan(scoreCandidate(busy, baseTask).score);
  });

  it('engineer on leave ranks below available engineer', () => {
    const available = candidate({});
    const onLeave = candidate({ onLeaveUntil: NOW + 24 * 60 * 60 * 1000 });
    const recs = recommendEngineers([onLeave, available], baseTask);
    expect(recs[0]!.userId).toBe(available.userId);
  });

  it('engineer not rostered on the task weekday is penalized', () => {
    const rostered = candidate({ availableWeekdays: [WEDNESDAY] });
    const notRostered = candidate({ availableWeekdays: [(WEDNESDAY + 1) % 7] });
    expect(scoreCandidate(rostered, baseTask).score).toBeGreaterThan(scoreCandidate(notRostered, baseTask).score);
  });

  it('results are deterministic (no randomness)', () => {
    const candidates = [candidate({ userId: 'u1' }), candidate({ userId: 'u2' }), candidate({ userId: 'u3' })];
    const run1 = recommendEngineers(candidates, baseTask).map((r) => `${r.userId}:${r.score}`);
    const run2 = recommendEngineers([...candidates].reverse(), baseTask).map((r) => `${r.userId}:${r.score}`);
    expect(run1).toEqual(run2);
  });

  it('explanations include every factor', () => {
    const rec = scoreCandidate(candidate({ skills: [{ skill: 'electrical', level: 2 }], homeRegionId: 'reg_1' }), baseTask);
    const names = new Set(rec.factors.map((f) => f.name));
    expect(names.has('skills')).toBe(true);
    expect(names.has('region')).toBe(true);
    expect(names.has('workload')).toBe(true);
    expect(names.has('availability')).toBe(true);
    expect(rec.factors.every((f) => f.detail.length > 0)).toBe(true);
  });

  it('respects the limit', () => {
    const many = Array.from({ length: 10 }, (_, i) => candidate({ userId: `u${i}` }));
    expect(recommendEngineers(many, baseTask, 3)).toHaveLength(3);
  });

  it('skill coverage is reported', () => {
    const partial = candidate({ skills: [{ skill: 'electrical', level: 3 }] });
    const rec = scoreCandidate(partial, { ...baseTask, requiredSkills: ['electrical', 'hvac'] });
    expect(rec.skillCoverage).toBeCloseTo(0.5);
  });
});