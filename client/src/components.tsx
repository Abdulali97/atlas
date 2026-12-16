import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { ApiError } from './api';
import { useStore } from './store';

// ---------- formatting ----------

const dtf = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export function fmtDateTime(ms: number | null | undefined): string {
  return ms ? dtf.format(new Date(ms)) : '—';
}
export function fmtDate(ms: number | null | undefined): string {
  return ms ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(ms)) : '—';
}
export function timeAgo(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return '—';
  const s = Math.round((now - ms) / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}
export function fmtDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  const neg = ms < 0;
  let s = Math.round(Math.abs(ms) / 1000);
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60);
  const body = d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
  return neg ? `+${body}` : body;
}
export function fmtNum(n: number | null | undefined): string {
  return n === null || n === undefined ? '—' : new Intl.NumberFormat().format(n);
}

/** Re-renders every `ms` so countdowns stay honest. */
export function useTicker(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

// ---------- status rendering ----------

const STATUS_TONE: Record<string, string> = {
  open: 'warn', acknowledged: 'info', investigating: 'info', mitigated: 'ok',
  resolved: 'ok', closed: 'neutral',
  draft: 'neutral', assigned: 'info', scheduled: 'info', in_progress: 'warn',
  completed: 'ok', approved: 'ok', rejected: 'breach', cancelled: 'neutral',
  operational: 'ok', degraded: 'warn', down: 'breach', maintenance: 'info',
  active: 'ok', reserved: 'info', consumed: 'neutral', released: 'neutral',
};

export function StatusPill({ status }: { status: string }) {
  return (
    <span className={`pill ${STATUS_TONE[status] ?? 'neutral'}`}>
      <span className="dot" />
      {status.replaceAll('_', ' ')}
    </span>
  );
}

export function SeverityChip({ severity }: { severity: string }) {
  const n = severity.replace('sev', '');
  return <span className={`sev sev-${n}`} title={`Severity ${n}`}>S{n}</span>;
}

export function SlaChip({ label, dueAt, pausedAt, breached }: {
  label: string; dueAt: number | null | undefined; pausedAt?: number | null; breached?: boolean;
}) {
  const now = useTicker();
  if (!dueAt) return <span className="sla-chip">{label} —</span>;
  if (breached) return <span className="sla-chip breached">{label} breached</span>;
  if (pausedAt) return <span className="sla-chip paused" title="SLA clock paused">{label} paused</span>;
  const left = dueAt - now;
  const risky = left < 60 * 60_000;
  return (
    <span className={`sla-chip ${risky ? 'at-risk' : ''}`} title={`Due ${fmtDateTime(dueAt)}`}>
      {label} {left >= 0 ? fmtDuration(left) : `over ${fmtDuration(-left)}`}
    </span>
  );
}

// ---------- states ----------

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="state-box" role="status" aria-live="polite">
      <div className="spinner" />
      <div className="mt-1 small">{label}…</div>
    </div>
  );
}

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="state-box">
      <div className="big">{title}</div>
      {hint && <div className="small">{hint}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: ApiError; retry?: () => void }) {
  return (
    <div className="state-box" role="alert">
      <div className="big">{error.status === 0 ? 'Server unreachable' : `Something went wrong (${error.status})`}</div>
      <div className="small">{error.message}</div>
      {error.requestId && <div className="mono-tag mt-1">request {error.requestId}</div>}
      {retry && <div className="mt-2"><button className="btn sm" onClick={retry}>Retry</button></div>}
    </div>
  );
}

// ---------- table ----------

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  num?: boolean;
  width?: number;
}

export function DataTable<T>({ rows, columns, onRowClick, rowClass, empty }: {
  rows: T[];
  columns: Column<T>[];
  onRowClick?: (row: T) => void;
  rowClass?: (row: T) => string | undefined;
  empty?: ReactNode;
}) {
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  if (rows.length === 0) return <>{empty ?? <EmptyState title="Nothing here yet" />}</>;
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.num ? 'num' : ''} style={c.width ? { width: c.width } : undefined}>{c.header}</th>
            ))}
          </tr>
        </thead>
        <tbody ref={bodyRef}
          onKeyDown={(e) => {
            // Roving keyboard navigation: arrows move between rows, Enter opens.
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter') return;
            const trs = Array.from(bodyRef.current?.querySelectorAll('tr[data-idx]') ?? []);
            const idx = trs.findIndex((tr) => tr === document.activeElement);
            if (e.key === 'Enter' && idx >= 0) { (trs[idx] as HTMLElement).click(); return; }
            const next = e.key === 'ArrowDown' ? Math.min(idx + 1, trs.length - 1) : Math.max(idx - 1, 0);
            e.preventDefault();
            (trs[next] as HTMLElement | undefined)?.focus();
          }}
        >
          {rows.map((row, i) => (
            <tr
              key={(row as { id?: string }).id ?? i}
              data-idx={i}
              tabIndex={onRowClick ? 0 : -1}
              className={rowClass?.(row)}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
            >
              {columns.map((c) => (
                <td key={c.key} className={c.num ? 'num' : ''}>{c.render(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPage }: {
  page: number; pageSize: number; total: number; onPage: (p: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="flex mt-2">
      <span className="text-muted small">
        {fmtNum((page - 1) * pageSize + 1)}–{fmtNum(Math.min(page * pageSize, total))} of {fmtNum(total)}
      </span>
      <span className="spacer" />
      <button className="btn sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>← Prev</button>
      <span className="small text-dim nowrap">{page} / {pages}</span>
      <button className="btn sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next →</button>
    </div>
  );
}

// ---------- modal ----------

export function Modal({ title, onClose, children, footer, wide }: {
  title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('input, select, textarea, button')?.focus();
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} ref={ref}
        style={wide ? { width: 'min(760px, 100%)' } : undefined}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// ---------- forms ----------

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
      {hint && <span className="small text-muted">{hint}</span>}
    </div>
  );
}

/** Runs an async action, surfacing failures as a toast; returns success boolean. */
export function useAction() {
  const { toast } = useStore();
  const [busy, setBusy] = useState(false);
  const run = useMemo(() => async (fn: () => Promise<unknown>, okMsg?: string): Promise<boolean> => {
    setBusy(true);
    try {
      await fn();
      if (okMsg) toast('ok', okMsg);
      return true;
    } catch (e) {
      toast('error', e instanceof ApiError ? e.message : 'Unexpected error');
      return false;
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return { busy, run };
}

// ---------- app shell ----------

const NAV: { group: string; items: { to: string; label: string; icon: string; perm?: string; end?: boolean }[] }[] = [
  {
    group: 'Operations',
    items: [
      { to: '/', label: 'Overview', icon: '◧', end: true },
      { to: '/incidents', label: 'Incidents', icon: '⚠', perm: 'incidents:read' },
      { to: '/workorders', label: 'Work orders', icon: '☰', perm: 'workorders:read' },
      { to: '/sla', label: 'SLA monitor', icon: '◔', perm: 'sla:read' },
      { to: '/schedule', label: 'Scheduling', icon: '▤', perm: 'workorders:read' },
    ],
  },
  {
    group: 'Infrastructure',
    items: [
      { to: '/assets', label: 'Assets', icon: '⌘', perm: 'assets:read' },
      { to: '/inventory', label: 'Inventory', icon: '▦', perm: 'inventory:read' },
      { to: '/inventory/movements', label: 'Movements', icon: '⇄', perm: 'inventory:read' },
    ],
  },
  {
    group: 'Governance',
    items: [
      { to: '/audit', label: 'Audit log', icon: '☰', perm: 'audit:read' },
      { to: '/admin', label: 'Org & users', icon: '⚙', perm: 'users:read' },
    ],
  },
];

export function Shell({ title, crumb, actions, children }: {
  title: string; crumb?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  const { session, theme, toggleTheme, logout, sseLive } = useStore();
  const navigate = useNavigate();
  return (
    <div className="shell">
      <a className="skip-link" href="#main">Skip to content</a>
      <nav className="rail" aria-label="Primary">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">A</span>
          <span>
            <div className="brand-name">ATLAS</div>
            <div className="brand-sub">{session?.org.name ?? '—'}</div>
          </span>
        </div>
        <div className="rail-nav">
          {NAV.map((g) => (
            <div key={g.group}>
              <div className="rail-group">{g.group}</div>
              {g.items.filter((it) => !it.perm || session?.permissions.includes(it.perm)).map((it) => (
                <NavLink key={it.to} to={it.to} end={it.end}
                  className={({ isActive }) => `rail-link${isActive ? ' active' : ''}`}>
                  <span className="ico" aria-hidden="true">{it.icon}</span>
                  {it.label}
                </NavLink>
              ))}
            </div>
          ))}
        </div>
        <div className="rail-foot">
          <span className="who">
            <div className="who-name">{session?.user.name}</div>
            <div className="who-role">{session?.role.replaceAll('_', ' ')}</div>
          </span>
          <button className="btn ghost sm" title="Toggle theme" aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} onClick={toggleTheme}>
            {theme === 'dark' ? '☀' : '☾'}
          </button>
          <button className="btn ghost sm" title="Sign out" onClick={async () => { await logout(); navigate('/login'); }}>⏻</button>
        </div>
      </nav>
      <div className="main">
        <header className="topbar">
          <h1>{title}</h1>
          {crumb && <span className="crumb">/ {crumb}</span>}
          <span className="spacer" />
          <span className={`live-dot ${sseLive ? 'on' : 'offline'}`}>{sseLive ? 'live' : 'offline'}</span>
          {actions}
        </header>
        <main id="main" className="content" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}

export function RequirePerm({ perm, children }: { perm: string; children: ReactNode }) {
  const { can } = useStore();
  if (!can(perm)) {
    return <EmptyState title="Not available for your role" hint={`Requires the ${perm} permission.`} />;
  }
  return <>{children}</>;
}

/** Breadcrumb-friendly page header used inside content areas. */
export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex mb-1">
      <h2>{children}</h2>
      <span className="spacer" />
      {right}
    </div>
  );
}

export { Link };