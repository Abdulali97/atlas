import { PRIORITY_WEIGHT, type Priority } from '../state/workorder.ts';

/**
 * Explainable engineer-assignment recommendation.
 *
 * Deterministic weighted scoring over five factors — no randomness:
 *
 *   skills    +25 per matched skill, scaled by proficiency level (level/5);
 *             −20 per REQUIRED skill the engineer lacks (hard signal, not filter:
 *             a missing skill should not remove someone when nobody qualifies)
 *   region    +25 when the engineer's home region matches the task region
 *   workload  −10 per weighted point of active work (urgent=4, high=3, medium=2,
 *             low=1); −5 per active work order beyond the first (context switching)
 *   availabil +30 when available on the task's weekday AND not on leave;
 *   ty        −40 otherwise (still rankable, just penalized)
 *   priority  when the task is urgent/high, −5 per active WO (load hurts more
 *             when the clock is short)
 *
 * Tie-break: fewer active work orders, then lexicographic user id — so results
 * are stable and reproducible. Each recommendation carries its factor breakdown.
 */

export interface CandidateInput {
  userId: string;
  name: string;
  skills: { skill: string; level: number }[]; // proficiency 1..5
  homeRegionId: string | null;
  availableWeekdays: number[]; // 0=Sun..6=Sat
  onLeaveUntil: number | null; // epoch ms, null when not on leave
  activeWorkOrders: { priority: Priority; dueAt: number | null }[];
  completedLast30d: number;
}

export interface TaskInput {
  requiredSkills: string[];
  regionId: string | null;
  priority: Priority;
  scheduledDate: number | null; // epoch ms; weekday derived
  now: number;
}

export interface Factor {
  name: string;
  points: number;
  detail: string;
}

export interface Recommendation {
  userId: string;
  name: string;
  score: number;
  factors: Factor[];
  activeWorkOrderCount: number;
  skillCoverage: number; // 0..1 fraction of required skills held
}

const W = {
  skillMatchPerLevel: 5, // * level  → up to +25 per skill at level 5
  missingSkill: -20,
  regionMatch: 25,
  workloadPerPoint: -10,
  extraWo: -5,
  available: 30,
  unavailable: -40,
  urgentLoad: -5,
};

export function scoreCandidate(c: CandidateInput, task: TaskInput): Recommendation {
  const factors: Factor[] = [];

  // --- skills ---
  const held = new Map(c.skills.map((s) => [s.skill.toLowerCase(), s.level]));
  let skillPoints = 0;
  let matched = 0;
  for (const req of task.requiredSkills) {
    const level = held.get(req.toLowerCase());
    if (level !== undefined) {
      matched++;
      skillPoints += W.skillMatchPerLevel * level;
      factors.push({ name: 'skills', points: W.skillMatchPerLevel * level, detail: `has "${req}" at level ${level}` });
    } else {
      skillPoints += W.missingSkill;
      factors.push({ name: 'skills', points: W.missingSkill, detail: `missing required skill "${req}"` });
    }
  }
  if (task.requiredSkills.length === 0) {
    factors.push({ name: 'skills', points: 0, detail: 'no specific skills required' });
  }

  // --- region affinity ---
  let regionPoints = 0;
  if (task.regionId && c.homeRegionId === task.regionId) {
    regionPoints = W.regionMatch;
    factors.push({ name: 'region', points: regionPoints, detail: 'home region matches task region' });
  } else {
    factors.push({ name: 'region', points: 0, detail: task.regionId ? 'different region (neutral)' : 'task has no region' });
  }

  // --- workload ---
  const weighted = c.activeWorkOrders.reduce((sum, wo) => sum + PRIORITY_WEIGHT[wo.priority], 0);
  let workloadPoints = weighted * W.workloadPerPoint;
  if (c.activeWorkOrders.length > 1) {
    workloadPoints += (c.activeWorkOrders.length - 1) * W.extraWo;
  }
  factors.push({
    name: 'workload',
    points: workloadPoints,
    detail: `${c.activeWorkOrders.length} active work order(s), weighted load ${weighted}`,
  });

  // --- availability ---
  let availPoints = 0;
  const taskWeekday = task.scheduledDate !== null ? new Date(task.scheduledDate).getDay() : new Date(task.now).getDay();
  const onLeave = c.onLeaveUntil !== null && c.onLeaveUntil > task.now;
  const weekdayOk = c.availableWeekdays.includes(taskWeekday);
  if (onLeave) {
    availPoints = W.unavailable;
    factors.push({ name: 'availability', points: availPoints, detail: 'on leave' });
  } else if (!weekdayOk) {
    availPoints = W.unavailable;
    factors.push({ name: 'availability', points: availPoints, detail: `not rostered on weekday ${taskWeekday}` });
  } else {
    availPoints = W.available;
    factors.push({ name: 'availability', points: availPoints, detail: 'available' });
  }

  // --- priority-sensitive load ---
  let priorityPoints = 0;
  if ((task.priority === 'urgent' || task.priority === 'high') && c.activeWorkOrders.length > 0) {
    priorityPoints = W.urgentLoad * c.activeWorkOrders.length;
    factors.push({
      name: 'priority_fit',
      points: priorityPoints,
      detail: `${task.priority} task discounted by current load`,
    });
  }

  const score = skillPoints + regionPoints + workloadPoints + availPoints + priorityPoints;
  return {
    userId: c.userId,
    name: c.name,
    score,
    factors,
    activeWorkOrderCount: c.activeWorkOrders.length,
    skillCoverage: task.requiredSkills.length === 0 ? 1 : matched / task.requiredSkills.length,
  };
}

export function recommendEngineers(candidates: CandidateInput[], task: TaskInput, limit = 5): Recommendation[] {
  return candidates
    .map((c) => scoreCandidate(c, task))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.activeWorkOrderCount !== b.activeWorkOrderCount) return a.activeWorkOrderCount - b.activeWorkOrderCount;
      return a.userId.localeCompare(b.userId);
    })
    .slice(0, limit);
}