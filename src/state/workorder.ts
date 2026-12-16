import { unprocessable } from '../errors.ts';

/**
 * Work order state machine:
 *
 *   draft → assigned → scheduled → in_progress → completed → approved
 *              ↑           |            |             |          ↓
 *              └───────────┴────────────┴─────────────┘       rejected → assigned/in_progress (rework)
 *   any active state → cancelled (terminal)
 *
 * Server-enforced guards (see assertWorkOrderTransition + route-level checks):
 *  - assigning requires an assignee
 *  - scheduling requires scheduled_start/end
 *  - completing requires ALL checklist items done (checked in route/service)
 *    and consumes the work order's active inventory reservations atomically
 *  - approving/rejecting requires a different user than the assignee
 *    (separation of duties) and the workorders:approve permission
 */
export const WO_STATUSES = [
  'draft', 'assigned', 'scheduled', 'in_progress', 'completed', 'approved', 'rejected', 'cancelled',
] as const;
export type WorkOrderStatus = (typeof WO_STATUSES)[number];

export const WO_TRANSITIONS: Record<WorkOrderStatus, WorkOrderStatus[]> = {
  draft: ['assigned', 'cancelled'],
  assigned: ['scheduled', 'in_progress', 'cancelled'],
  scheduled: ['in_progress', 'assigned', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: ['approved', 'rejected'],
  approved: [],
  rejected: ['assigned', 'in_progress', 'cancelled'],
  cancelled: [],
};

export function isWorkOrderStatus(v: unknown): v is WorkOrderStatus {
  return typeof v === 'string' && (WO_STATUSES as readonly string[]).includes(v);
}

export function canTransitionWO(from: WorkOrderStatus, to: WorkOrderStatus): boolean {
  return WO_TRANSITIONS[from].includes(to);
}

export function assertWorkOrderTransition(from: WorkOrderStatus, to: WorkOrderStatus): void {
  if (!canTransitionWO(from, to)) {
    throw unprocessable(
      `Invalid work order transition: ${from} → ${to}. Allowed: ${WO_TRANSITIONS[from].join(', ') || '(terminal)'}`,
      'invalid_transition',
      { from, to, allowed: WO_TRANSITIONS[from] },
    );
  }
}

export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const PRIORITY_WEIGHT: Record<Priority, number> = {
  low: 1,
  medium: 2,
  high: 3,
  urgent: 4,
};

export const ACTIVE_WO_STATUSES: WorkOrderStatus[] = ['assigned', 'scheduled', 'in_progress'];

export function isActiveWO(status: WorkOrderStatus): boolean {
  return ACTIVE_WO_STATUSES.includes(status);
}