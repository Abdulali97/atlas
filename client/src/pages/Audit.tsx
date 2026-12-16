import { useMemo, useState } from 'react';
import { api, type Page } from '../api';
import { useApiData } from '../store';
import {
  DataTable, EmptyState, ErrorState, Loading, Pagination, Shell,
  fmtDateTime, type Column,
} from '../components';

interface AuditRow {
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

const PAGE_SIZE = 30;

export function AuditPage() {
  const [action, setAction] = useState('');
  const [resourceType, setResourceType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string | null>(null);

  const actions = useApiData<{ actions: string[] }>(() => api.get('/api/audit/actions'), []);

  const query = useMemo(() => {
    const q: Record<string, string | number> = { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE };
    if (action) q.action = action;
    if (resourceType) q.resourceType = resourceType;
    if (from) q.from = new Date(from).getTime();
    if (to) q.to = new Date(to).getTime() + 86_400_000;
    return q;
  }, [action, resourceType, from, to, page]);

  const { data, error, loading } = useApiData<Page<AuditRow>>(
    () => api.get('/api/audit', query), [JSON.stringify(query)]);

  const exportQuery = useMemo(() => {
    const p = new URLSearchParams();
    if (action) p.set('action', action);
    if (resourceType) p.set('resourceType', resourceType);
    if (from) p.set('from', String(new Date(from).getTime()));
    if (to) p.set('to', String(new Date(to).getTime() + 86_400_000));
    const s = p.toString();
    return `/api/audit/export.csv${s ? `?${s}` : ''}`;
  }, [action, resourceType, from, to]);

  const columns: Column<AuditRow>[] = [
    { key: 'when', header: 'When', render: (r) => <span className="nowrap mono" title={fmtDateTime(r.created_at)}>{fmtDateTime(r.created_at)}</span> },
    { key: 'actor', header: 'Actor', render: (r) => r.actor_label ?? <span className="text-muted">system</span> },
    {
      key: 'action', header: 'Action',
      render: (r) => <span className="mono" style={{ color: 'var(--text)' }}>{r.action}</span>,
    },
    {
      key: 'resource', header: 'Resource',
      render: (r) => r.resource_type
        ? <span className="text-dim">{r.resource_type}{r.resource_id ? <span className="mono-tag"> · {String(r.resource_id).slice(0, 10)}…</span> : null}</span>
        : '—',
    },
    { key: 'request', header: 'Request', render: (r) => <span className="mono-tag">{r.request_id ? String(r.request_id).slice(0, 12) : '—'}</span> },
    {
      key: 'expand', header: '',
      render: (r) => (
        <button className="btn ghost sm" aria-expanded={expanded === r.id}
          onClick={(e) => { e.stopPropagation(); setExpanded(expanded === r.id ? null : r.id); }}>
          {expanded === r.id ? '▾' : '▸'}
        </button>
      ),
    },
  ];

  return (
    <Shell title="Audit log" crumb="append-only · never contains secrets" actions={
      <a className="btn sm" href={exportQuery} download>Export CSV</a>
    }>
      <div className="toolbar">
        <select className="select" value={action} aria-label="Action filter"
          onChange={(e) => { setAction(e.target.value); setPage(1); }}>
          <option value="">All actions</option>
          {(actions.data?.actions ?? []).map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <input className="input" placeholder="Resource type…" aria-label="Resource type filter"
          value={resourceType} onChange={(e) => { setResourceType(e.target.value); setPage(1); }} style={{ width: 160 }} />
        <label className="flex small text-dim nowrap">From
          <input className="input" type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
        </label>
        <label className="flex small text-dim nowrap">To
          <input className="input" type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
        </label>
      </div>

      <div className="panel">
        {loading && !data ? <Loading label="Loading audit log" /> : null}
        {error ? <ErrorState error={error} /> : null}
        {data && (
          <>
            <DataTable
              rows={data.rows}
              columns={columns}
              onRowClick={(r) => setExpanded(expanded === r.id ? null : r.id)}
              empty={<EmptyState title="No audit events match" hint="Widen the filters — every write in ATLAS lands here." />}
            />
            {expanded && (() => {
              const row = data.rows.find((r) => r.id === expanded);
              if (!row) return null;
              return (
                <div className="panel-body" style={{ borderTop: '1px solid var(--border-strong)' }}>
                  <h3 className="mb-1">Event {row.action} <span className="mono-tag">{row.id}</span></h3>
                  <div className="grid cols-2">
                    <div>
                      <h3>Before</h3>
                      <pre className="mono-tag" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: '4px 0 0' }}>
                        {row.before ? JSON.stringify(row.before, null, 2) : '(none)'}
                      </pre>
                    </div>
                    <div>
                      <h3>After</h3>
                      <pre className="mono-tag" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: '4px 0 0' }}>
                        {row.after ? JSON.stringify(row.after, null, 2) : '(none)'}
                      </pre>
                    </div>
                  </div>
                  <p className="small text-muted mt-1">
                    Recorded {fmtDateTime(row.created_at)}{row.ip ? ` from ${row.ip}` : ''}
                    {row.request_id ? ` · request ${row.request_id}` : ''}. Passwords, tokens and secrets are redacted before storage.
                  </p>
                </div>
              );
            })()}
            <div style={{ padding: '0 12px 10px' }}>
              <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} onPage={setPage} />
            </div>
          </>
        )}
      </div>
    </Shell>
  );
}