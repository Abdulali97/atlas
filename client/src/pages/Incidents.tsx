import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type Page } from '../api';
import { useApiData, useStore } from '../store';
import {
  DataTable, EmptyState, ErrorState, Field, Loading, Modal, Pagination,
  SeverityChip, Shell, SlaChip, StatusPill, fmtDateTime, timeAgo, useAction,
  type Column,
} from '../components';

interface IncRow {
  id: string;
  number: string;
  title: string;
  severity: 'sev1' | 'sev2' | 'sev3' | 'sev4';
  status: string;
  owner_id?: string | null;
  owner_name?: string | null;
  asset_id?: string | null;
  asset_name?: string | null;
  site_name?: string | null;
  escalation_level?: number;
  duplicate_count?: number;
  work_order_count?: number;
  created_at: number;
  updated_at: number;
  version?: number;
  sla?: {
    ackDueAt: number; resolveDueAt: number;
    ackState: string; resolveState: string;
    pausedAt: number | null;
    ackRemainingMs: number; resolveRemainingMs: number;
    escalationLevel: number;
  } | null;
}

const PAGE_SIZE = 25;

export function IncidentsPage() {
  const { can, dataVersion } = useStore();
  const navigate = useNavigate();
  const [status, setStatus] = useState('open-true');
  const [severity, setSeverity] = useState('');
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [escalated, setEscalated] = useState('');
  const [page, setPage] = useState(1);
  const [showNew, setShowNew] = useState(false);

  const query = useMemo(() => {
    const q: Record<string, string | number> = { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE, sort: 'created_at', order: 'desc' };
    if (status === 'open-true') q.open = 'true';
    else if (status !== 'all') q.status = status;
    if (severity) q.severity = severity;
    if (search) q.search = search;
    if (escalated) q.escalated = escalated;
    return q;
  }, [status, severity, search, escalated, page]);

  const { data, error, loading } = useApiData<Page<IncRow>>(
    () => api.get('/api/incidents', query),
    [JSON.stringify(query), dataVersion],
  );

  const columns: Column<IncRow>[] = [
    { key: 'number', header: 'ID', render: (r) => <span className="mono">{r.number}</span> },
    { key: 'sev', header: 'Sev', render: (r) => <SeverityChip severity={r.severity} /> },
    {
      key: 'title', header: 'Incident',
      render: (r) => (
        <span>
          <span className="title">{r.title}</span>
          {r.escalation_level ? <span className="pill breach" style={{ marginLeft: 8 }}>L{r.escalation_level}</span> : null}
          {r.duplicate_count ? <span className="pill neutral" style={{ marginLeft: 6 }}>{r.duplicate_count} dup</span> : null}
        </span>
      ),
    },
    { key: 'status', header: 'Status', render: (r) => <StatusPill status={r.status} /> },
    {
      key: 'sla', header: 'SLA',
      render: (r) => {
        const s = r.sla;
        if (!s) return <span className="text-muted">—</span>;
        const ackDone = s.ackState === 'met' || s.ackState === 'acknowledged';
        return (
          <span className="flex" style={{ gap: 6 }}>
            {!ackDone && <SlaChip label="ack" dueAt={s.ackDueAt} breached={s.ackState === 'breached'} pausedAt={s.pausedAt} />}
            <SlaChip
              label="resolve"
              dueAt={s.resolveDueAt}
              breached={s.resolveState === 'breached'}
              pausedAt={s.pausedAt}
            />
          </span>
        );
      },
    },
    { key: 'asset', header: 'Asset', render: (r) => r.asset_name ?? <span className="text-muted">—</span> },
    { key: 'site', header: 'Site', render: (r) => r.site_name ?? <span className="text-muted">—</span> },
    { key: 'owner', header: 'Owner', render: (r) => r.owner_name ?? <span className="text-muted">unassigned</span> },
    { key: 'wos', header: 'WOs', num: true, render: (r) => r.work_order_count ?? 0 },
    { key: 'created', header: 'Created', render: (r) => <span className="nowrap" title={fmtDateTime(r.created_at)}>{timeAgo(r.created_at)}</span> },
  ];

  return (
    <Shell title="Incident command center" actions={can('incidents:write') ? (
      <button className="btn primary sm" onClick={() => setShowNew(true)}>+ Report incident</button>
    ) : undefined}>
      <div className="toolbar" role="search">
        <select className="select" value={status} aria-label="Status filter"
          onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="open-true">Open</option>
          <option value="all">All statuses</option>
          <option value="open">Open</option>
          <option value="acknowledged">Acknowledged</option>
          <option value="investigating">Investigating</option>
          <option value="mitigated">Mitigated</option>
          <option value="resolved">Resolved</option>
          <option value="closed">Closed</option>
        </select>
        <select className="select" value={severity} aria-label="Severity filter"
          onChange={(e) => { setSeverity(e.target.value); setPage(1); }}>
          <option value="">All severities</option>
          <option value="sev1">Sev 1 — critical</option>
          <option value="sev2">Sev 2 — high</option>
          <option value="sev3">Sev 3 — medium</option>
          <option value="sev4">Sev 4 — low</option>
        </select>
        <select className="select" value={escalated} aria-label="Escalation filter"
          onChange={(e) => { setEscalated(e.target.value); setPage(1); }}>
          <option value="">Any escalation</option>
          <option value="true">Escalated</option>
          <option value="false">Not escalated</option>
        </select>
        <input
          className="input grow"
          placeholder="Search title, number or description…"
          aria-label="Search incidents"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { setSearch(searchInput.trim()); setPage(1); } }}
        />
        <button className="btn" onClick={() => { setSearch(searchInput.trim()); setPage(1); }}>Search</button>
      </div>

      <div className="panel">
        {loading && !data ? <Loading label="Loading incidents" /> : null}
        {error ? <ErrorState error={error} /> : null}
        {data ? (
          <>
            <DataTable
              rows={data.rows}
              columns={columns}
              onRowClick={(r) => navigate(`/incidents/${r.id}`)}
              rowClass={(r) => (r.sla && (r.sla.resolveState === 'breached' || r.sla.ackState === 'breached') && r.status !== 'closed' && r.status !== 'resolved' ? 'row-breach' : undefined)}
              empty={<EmptyState title="No incidents match these filters" hint="Try widening the status or severity filter." />}
            />
            <div style={{ padding: '0 12px 10px' }}>
              <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} onPage={setPage} />
            </div>
          </>
        ) : null}
      </div>

      {showNew && <NewIncidentModal onClose={() => setShowNew(false)} />}
    </Shell>
  );
}

function NewIncidentModal({ onClose }: { onClose: () => void }) {
  const { toast } = useStore();
  const { run, busy } = useAction();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [severity, setSeverity] = useState('sev3');

  const { data: assets } = useApiData<{ rows: { id: string; name: string; site_id?: string }[] }>(
    () => api.get('/api/assets', { limit: 200 }), []);
  const { data: users } = useApiData<{ id: string; name: string; role: string }[]>(
    () => api.get('/api/admin/users'), ['users']);

  async function submit() {
    const ok = await run(() => api.post('/api/incidents', {
      title: title.trim(), description: description.trim(), severity,
    }), 'Incident reported');
    if (ok) { onClose(); }
    void toast; void navigate;
  }

  return (
    <Modal title="Report incident" onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || title.trim().length < 5} onClick={submit}>
          {busy ? 'Reporting…' : 'Report incident'}
        </button>
      </>}>
      <Field label="Title" hint="At least 5 characters. Identical open incidents are auto-linked as duplicates.">
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} />
      </Field>
      <Field label="Severity">
        <select className="select" value={severity} onChange={(e) => setSeverity(e.target.value)}>
          <option value="sev1">Sev 1 — critical</option>
          <option value="sev2">Sev 2 — high</option>
          <option value="sev3">Sev 3 — medium</option>
          <option value="sev4">Sev 4 — low</option>
        </select>
      </Field>
      <Field label="Description">
        <textarea className="input" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={10_000} />
      </Field>
      {assets?.rows && assets.rows.length > 0 && (
        <p className="small text-muted">
          Link affected assets from the incident detail page after reporting.
          {users ? ` ${users.length} teammates available for assignment.` : ''}
        </p>
      )}
    </Modal>
  );
}