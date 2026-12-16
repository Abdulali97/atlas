/**
 * Role-based access control matrix.
 *
 * Roles:
 *  - admin:             organization administrator — users, memberships, policies, everything
 *  - ops_manager:       operations manager — incidents, work orders, assets, analytics
 *  - dispatcher:        dispatch & scheduling — work order assignment, scheduling, engineers
 *  - engineer:          field engineer — own work orders, execution, evidence
 *  - inventory_manager: inventory — warehouses, stock, reservations, transfers
 *  - auditor:           read-only — view everything in the org, change nothing
 *
 * Permission strings are checked server-side on every route. The frontend may
 * hide UI accordingly but never relies on it for enforcement.
 */
export const ROLES = [
  'admin',
  'ops_manager',
  'dispatcher',
  'engineer',
  'inventory_manager',
  'auditor',
] as const;
export type Role = (typeof ROLES)[number];

export type Permission =
  // users & org
  | 'users:read' | 'users:write'
  | 'org:read' | 'org:write'
  // assets
  | 'assets:read' | 'assets:write'
  // incidents
  | 'incidents:read' | 'incidents:write' | 'incidents:triage' | 'incidents:resolve'
  // work orders
  | 'workorders:read' | 'workorders:write' | 'workorders:assign'
  | 'workorders:execute' | 'workorders:approve'
  // inventory
  | 'inventory:read' | 'inventory:write' | 'inventory:transfer'
  // sla & audit
  | 'sla:read' | 'audit:read'
  // analytics
  | 'analytics:read';

const ALL: Permission[] = [
  'users:read', 'users:write', 'org:read', 'org:write',
  'assets:read', 'assets:write',
  'incidents:read', 'incidents:write', 'incidents:triage', 'incidents:resolve',
  'workorders:read', 'workorders:write', 'workorders:assign',
  'workorders:execute', 'workorders:approve',
  'inventory:read', 'inventory:write', 'inventory:transfer',
  'sla:read', 'audit:read', 'analytics:read',
];

const MATRIX: Record<Role, Permission[]> = {
  admin: [...ALL],
  ops_manager: [
    'users:read', 'org:read',
    'assets:read', 'assets:write',
    'incidents:read', 'incidents:write', 'incidents:triage', 'incidents:resolve',
    'workorders:read', 'workorders:write', 'workorders:assign', 'workorders:approve',
    'inventory:read',
    'sla:read', 'audit:read', 'analytics:read',
  ],
  dispatcher: [
    'users:read', 'org:read',
    'assets:read',
    'incidents:read', 'incidents:write',
    'workorders:read', 'workorders:write', 'workorders:assign',
    'inventory:read',
    'sla:read', 'analytics:read',
  ],
  engineer: [
    'org:read',
    'assets:read',
    'incidents:read',
    'workorders:read', 'workorders:execute',
    'inventory:read',
  ],
  inventory_manager: [
    'users:read', 'org:read',
    'assets:read',
    'workorders:read',
    'inventory:read', 'inventory:write', 'inventory:transfer',
    'analytics:read',
  ],
  auditor: [
    'users:read', 'org:read',
    'assets:read',
    'incidents:read',
    'workorders:read',
    'inventory:read',
    'sla:read', 'audit:read', 'analytics:read',
  ],
};

export function rolePermissions(role: Role): Permission[] {
  return MATRIX[role];
}

export function can(role: Role, permission: Permission): boolean {
  return MATRIX[role].includes(permission);
}

export function isRole(v: unknown): v is Role {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v);
}