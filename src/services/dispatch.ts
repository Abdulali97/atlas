import type { Db } from '../db.ts';
import type { Clock } from '../clock.ts';
import { recommendEngineers, type CandidateInput, type TaskInput, type Recommendation } from './recommend.ts';
import type { Priority } from '../state/workorder.ts';
import { ACTIVE_WO_STATUSES } from '../state/workorder.ts';

/** Load all engineer candidates for an org with their full profile data. */
export function loadCandidates(db: Db, orgId: string, now: number): CandidateInput[] {
  const engineers = db.all(
    `SELECT u.id, u.name, m.region_id
       FROM users u
       JOIN memberships m ON m.user_id = u.id AND m.org_id = ?
      WHERE m.role = 'engineer' AND u.disabled = 0`,
    orgId);

  return engineers.map((e) => {
    const id = String(e.id);
    const skills = db.all(
      `SELECT s.name, us.level FROM user_skills us JOIN skills s ON s.id = us.skill_id WHERE us.user_id = ?`, id)
      .map((r) => ({ skill: String(r.name), level: Number(r.level) }));
    const availability = db.all(
      'SELECT weekday FROM availability WHERE user_id = ? AND available = 1', id)
      .map((r) => Number(r.weekday));
    // No explicit availability rows configured → assume all weekdays available.
    const configured = db.get('SELECT COUNT(*) AS c FROM availability WHERE user_id = ?', id);
    const weekdays = Number(configured?.c ?? 0) > 0 ? availability : [0, 1, 2, 3, 4, 5, 6];

    const leave = db.get(
      'SELECT MAX(end_at) AS end_at FROM time_off WHERE user_id = ? AND end_at > ?', id, now);
    const activeWorkOrders = db.all(
      `SELECT priority FROM work_orders
        WHERE org_id = ? AND assignee_id = ? AND status IN (${ACTIVE_WO_STATUSES.map(() => '?').join(',')})`,
      orgId, id, ...ACTIVE_WO_STATUSES)
      .map((r) => ({ priority: String(r.priority) as Priority, dueAt: null }));

    const completed30 = Number(db.get(
      `SELECT COUNT(*) AS c FROM work_orders
        WHERE org_id = ? AND assignee_id = ? AND status = 'approved' AND decided_at >= ?`,
      orgId, id, now - 30 * 24 * 60 * 60 * 1000)?.c ?? 0);

    return {
      userId: id,
      name: String(e.name),
      skills,
      homeRegionId: e.region_id ? String(e.region_id) : null,
      availableWeekdays: weekdays,
      onLeaveUntil: leave?.end_at ? Number(leave.end_at) : null,
      activeWorkOrders,
      completedLast30d: completed30,
    };
  });
}

export function recommendForWorkOrder(db: Db, clock: Clock, orgId: string, wo: Record<string, unknown>, limit = 5): Recommendation[] {
  const now = clock.now();
  const requiredSkills = db.all(
    'SELECT s.name FROM work_order_required_skills wr JOIN skills s ON s.id = wr.skill_id WHERE wr.work_order_id = ?',
    String(wo.id)).map((r) => String(r.name));
  const task: TaskInput = {
    requiredSkills,
    regionId: wo.region_id ? String(wo.region_id) : null,
    priority: String(wo.priority) as Priority,
    scheduledDate: wo.scheduled_start ? Number(wo.scheduled_start) : null,
    now,
  };
  return recommendEngineers(loadCandidates(db, orgId, now), task, limit);
}