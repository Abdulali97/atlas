// Typed fetch wrapper for the ATLAS API.
// - sends the session cookie (credentials: 'include')
// - attaches the CSRF header on every mutating request (server rejects otherwise)
// - normalizes the { error: { code, message, requestId } } envelope into ApiError

export class ApiError extends Error {
  code: string;
  requestId?: string;
  details?: unknown;
  status: number;
  constructor(status: number, code: string, message: string, requestId?: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

let csrfToken: string | null = null;
export function setCsrfToken(t: string | null): void {
  csrfToken = t;
}

export type Query = Record<string, string | number | boolean | undefined | null>;

function qs(query?: Query): string {
  if (!query) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v || v === 0 || v === false) p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

async function request<T>(method: string, url: string, opts: { body?: unknown; query?: Query; raw?: boolean; headers?: Record<string, string> } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    if (csrfToken) headers['x-csrf-token'] = csrfToken;
  }
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      credentials: 'include',
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    throw new ApiError(0, 'network_error', 'Cannot reach the ATLAS server. Is it running?');
  }
  if (opts.raw) {
    if (!res.ok) throw new ApiError(res.status, 'http_error', `Request failed (${res.status})`);
    return (await res.text()) as unknown as T;
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string; requestId?: string; details?: unknown } } | null)?.error;
    throw new ApiError(
      res.status,
      err?.code ?? 'http_error',
      err?.message ?? `Request failed (${res.status})`,
      err?.requestId,
      err?.details,
    );
  }
  return json as T;
}

export const api = {
  get: <T>(url: string, query?: Query) => request<T>('GET', url + qs(query)),
  post: <T>(url: string, body?: unknown, headers?: Record<string, string>) => request<T>('POST', url, { body: body ?? {}, headers }),
  put: <T>(url: string, body?: unknown, headers?: Record<string, string>) => request<T>('PUT', url, { body: body ?? {}, headers }),
  patch: <T>(url: string, body?: unknown, headers?: Record<string, string>) => request<T>('PATCH', url, { body: body ?? {}, headers }),
  del: <T>(url: string) => request<T>('DELETE', url),
  delWith: <T>(url: string, body: unknown) => request<T>('DELETE', url, { body: body ?? {} }),
  raw: (url: string) => request<string>('GET', url, { raw: true }),
};

/** Fresh key for idempotent mutations (reservations, receipts, …). */
export function newIdempotencyKey(): string {
  return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// ---------- shared DTO shapes (subset used by the UI) ----------

export interface SessionUser { id: string; email: string; name: string }
export interface Session {
  user: SessionUser;
  org: { id: string; name: string };
  role: string;
  permissions: string[];
  csrfToken: string;
  expiresAt?: number;
}

export interface Page<T> { rows: T[]; total: number; limit?: number; offset?: number; page?: number; pageSize?: number }

export interface Incident {
  id: string;
  number: string;
  title: string;
  description?: string | null;
  severity: 'sev1' | 'sev2' | 'sev3' | 'sev4';
  status: string;
  asset_id?: string | null;
  site_id?: string | null;
  region_id?: string | null;
  reported_by?: string | null;
  assignee_id?: string | null;
  assignee_name?: string | null;
  duplicate_of?: string | null;
  duplicate_count?: number;
  escalation_level?: number;
  resolution_summary?: string | null;
  created_at: number;
  updated_at: number;
  acknowledged_at?: number | null;
  resolved_at?: number | null;
  closed_at?: number | null;
  version?: number;
  work_order_count?: number;
  sla?: SlaInfo | null;
}

export interface SlaInfo {
  state?: string;
  ackState?: string;
  ackDueAt?: number | null;
  ackBreachedAt?: number | null;
  ackedAt?: number | null;
  resolveDueAt?: number | null;
  resolveBreachedAt?: number | null;
  pausedAt?: number | null;
  pausedAccumMs?: number;
  escalationLevel?: number;
  policyName?: string | null;
}

export interface WorkOrder {
  id: string;
  number: string;
  title: string;
  description?: string | null;
  status: string;
  priority?: string;
  incident_id?: string | null;
  incident_number?: string | null;
  asset_id?: string | null;
  assignee_id?: string | null;
  assignee_name?: string | null;
  created_by?: string | null;
  approved_by?: string | null;
  scheduled_for?: number | null;
  due_at?: number | null;
  completed_at?: number | null;
  closed_at?: number | null;
  rejection_reason?: string | null;
  version?: number;
  checklist?: ChecklistItem[];
  required_skills?: string[];
  evidence?: Evidence[];
  reservations?: Reservation[];
}

export interface ChecklistItem { id: string; label: string; done: boolean; done_by?: string | null; done_at?: number | null }
export interface Evidence { id: string; kind: string; note?: string | null; url?: string | null; created_at: number; created_by?: string | null }
export interface Reservation {
  id: string;
  product_id: string;
  sku?: string;
  product_name?: string;
  warehouse_id: string;
  warehouse_name?: string;
  qty: number;
  status: string;
  created_at: number;
}

export interface Asset {
  id: string;
  name: string;
  kind: string;
  status: string;
  site_id?: string | null;
  building_id?: string | null;
  parent_id?: string | null;
  serial?: string | null;
  meta?: Record<string, unknown> | null;
  created_at?: number;
}

export interface Site { id: string; name: string; region_id: string; code?: string }
export interface Region { id: string; name: string; code?: string }
export interface Building { id: string; name: string; site_id: string }

export interface StockRow {
  product_id: string;
  sku: string;
  product_name: string;
  warehouse_id: string;
  warehouse_name?: string;
  on_hand: number;
  reserved: number;
  reorder_point?: number;
  unit?: string;
}

export interface Movement {
  id: string;
  kind: string;
  product_id: string;
  sku?: string;
  product_name?: string;
  warehouse_id: string;
  warehouse_name?: string;
  to_warehouse_id?: string | null;
  on_hand_delta: number;
  reserved_delta: number;
  qty?: number;
  note?: string | null;
  transfer_id?: string | null;
  work_order_id?: string | null;
  created_by?: string | null;
  created_at: number;
  idempotency_key?: string | null;
}

export interface AuditEvent {
  id: string;
  org_id: string;
  actor_id?: string | null;
  actor_label?: string | null;
  action: string;
  resource_type?: string | null;
  resource_id?: string | null;
  before?: unknown;
  after?: unknown;
  request_id?: string | null;
  ip?: string | null;
  created_at: number;
}

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  role: string;
  disabled?: number;
  region_id?: string | null;
  region_name?: string | null;
  skills?: { name: string; level: number }[];
  active_work_orders?: number;
}

export interface Warehouse { id: string; name: string; code?: string; location?: string | null }
export interface Product { id: string; sku: string; name: string; unit?: string; reorder_point?: number }