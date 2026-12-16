import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type Page } from '../api';
import { useApiData, useStore } from '../store';
import {
  DataTable, EmptyState, ErrorState, Loading, Modal, Pagination, Field,
  Shell, StatusPill, fmtDate, useAction, type Column,
} from '../components';

interface WoRow {
  id: string;
  number: string;
  title: string;
  status: string;
  priority: string;
  assignee_id?: string | null;
  assignee_name?: string | null;
  incident_id?: string | null;
  incident_number?: string | null;
  asset_name?: string | null;
  due_at?: number | null;
  created_at: number;
  checklist_done?: number;
  checklist_total?: number;
}

const BOARD_COLS = ['draft', 'assigned', 'scheduled', 'in_progress', 'completed', 'approved'] as const;
const PRIORITY_TONE: Record<string, string> = { urgent: 'breach', high: 'warn', medium: 'info', low: 'neutral' };

export function WorkOrdersPage() {
  const { can } = useStore();
  const navigate = useNavigate();
  const [view, setView] = useState<'board' | 'table'>('board');
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [overdue, setOverdue] = useState('');
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [page, setPage] = useState(1);
  const [showNew, setShowNew] = useState(false);
  const pageSize = 25;

  const query = useMemo(() => {
    const q: Record<string, string | number> = { limit: view === 'board' ? 200 : pageSize, offset: (page - 1) * pageSize, sort: 'priority', order: 'asc' };
    if (status) q.status = status;
    if (priority) q.priority = priority;
    if (overdue) q.overdue = overdue;
    if (search) q.search = search;
    return q;
  }, [status, priority, overdue, search, page, view]);

  const { data, error, loading } = useApiData<Page<WoRow>>(() => api.get('/api/work-orders', query), [JSON.stringify(query)]);

  const grouped = useMemo(() => {
    const map = new Map<string, WoRow[]>();
    for (const c of BOARD_COLS) map.set(c, []);
    for (const r of data?.rows ?? []) map.get(r.status)?.push(r);
    return map;
  }, [data]);

  const columns: Column<WoRow>[] = [
    { key: 'number', header: 'ID', render: (r) => <span className="mono">{r.number}</span> },
    { key: 'title', header: 'Work order', render: (r) => <span className="title">{r.title}</span> },
    { key: 'status', header: 'Status', render: (r) => <StatusPill status={r.status} /> },
    { key: 'prio', header: 'Priority', render: (r) => <span className={`pill ${PRIORITY_TONE[r.priority] ?? 'neutral'}`}>{r.priority}</span> },
    { key: 'assignee', header: 'Assignee', render: (r) => r.assignee_name ?? <span className="text-muted">unassigned</span> },
    { key: 'incident', header: 'Incident', render: (r) => r.incident_number ? <span className="mono">{r.incident_number}</span> : '—' },
    {
      key: 'checklist', header: 'Checklist',
      render: (r) => r.checklist_total ? <span className="mono">{r.checklist_done}/{r.checklist_total}</span> : '—',
    },
    { key: 'due', header: 'Due', render: (r) => r.due_at ? <span className={`mono ${r.due_at < Date.now() && !['approved', 'cancelled', 'rejected'].includes(r.status) ? 'text-dim' : ''}`}>{fmtDate(r.due_at)}</span> : '—' },
  ];

  return (
    <Shell title="Work orders" actions={
      <span className="flex">
        <div className="tabs" style={{ margin: 0, borderBottom: 'none' }} role="tablist" aria-label="View">
          <button className={`tab ${view === 'board' ? 'active' : ''}`} onClick={() => setView('board')} role="tab" aria-selected={view === 'board'}>Board</button>
          <button className={`tab ${view === 'table' ? 'active' : ''}`} onClick={() => setView('table')} role="tab" aria-selected={view === 'table'}>Table</button>
        </div>
        {can('workorders:write') && <button className="btn primary sm" onClick={() => setShowNew(true)}>+ New work order</button>}
      </span>
    }>
      <div className="toolbar">
        <select className="select" value={status} aria-label="Status filter" onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">{view === 'board' ? 'All board statuses' : 'All statuses'}</option>
          {[...BOARD_COLS, 'rejected', 'cancelled'].map((s) => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}
        </select>
        <select className="select" value={priority} aria-label="Priority filter" onChange={(e) => { setPriority(e.target.value); setPage(1); }}>
          <option value="">All priorities</option>
          <option value="urgent">Urgent</option><option value="high">High</option>
          <option value="medium">Medium</option><option value="low">Low</option>
        </select>
        <label className="flex small text-dim nowrap">
          <input type="checkbox" checked={overdue === 'true'} onChange={(e) => { setOverdue(e.target.checked ? 'true' : ''); setPage(1); }} />
          Overdue only
        </label>
        <input className="input grow" placeholder="Search title or number…" aria-label="Search work orders"
          value={searchInput} onChange={(e) => setSearchInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { setSearch(searchInput.trim()); setPage(1); } }} />
        <button className="btn" onClick={() => { setSearch(searchInput.trim()); setPage(1); }}>Search</button>
      </div>

      {loading && !data ? <Loading label="Loading work orders" /> : null}
      {error ? <ErrorState error={error} /> : null}

      {data && view === 'board' && (
        <div className="board" role="list" aria-label="Work order board">
          {BOARD_COLS.map((col) => (
            <div className="board-col" key={col} role="listitem">
              <div className="board-col-head">
                <StatusPill status={col} />
                <span className="n">{grouped.get(col)?.length ?? 0}</span>
              </div>
              <div className="board-col-body">
                {(grouped.get(col) ?? []).length === 0
                  ? <div className="small text-muted" style={{ padding: '10px 6px' }}>Nothing here.</div>
                  : (grouped.get(col) ?? []).map((wo) => (
                    <div className="card-mini" key={wo.id} tabIndex={0} role="button"
                      onClick={() => navigate(`/workorders/${wo.id}`)}
                      onKeyDown={(e) => { if (e.key === 'Enter') navigate(`/workorders/${wo.id}`); }}>
                      <div className="cm-title">{wo.title}</div>
                      <div className="cm-meta">
                        <span className="mono">{wo.number}</span>
                        <span className={`pill ${PRIORITY_TONE[wo.priority] ?? 'neutral'}`}>{wo.priority}</span>
                        {wo.assignee_name && <span>· {wo.assignee_name}</span>}
                        {wo.incident_number && <span className="mono">· {wo.incident_number}</span>}
                        {wo.due_at && <span>· due {fmtDate(wo.due_at)}</span>}
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {data && view === 'table' && (
        <div className="panel">
          <DataTable rows={data.rows} columns={columns} onRowClick={(r) => navigate(`/workorders/${r.id}`)}
            empty={<EmptyState title="No work orders match these filters" hint="Adjust the filters or create a new work order." />} />
          <div style={{ padding: '0 12px 10px' }}>
            <Pagination page={page} pageSize={pageSize} total={data.total} onPage={setPage} />
          </div>
        </div>
      )}

      {showNew && <NewWoModal onClose={() => setShowNew(false)} />}
    </Shell>
  );
}

function NewWoModal({ onClose }: { onClose: () => void }) {
  const { run, busy } = useAction();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState('medium');
  const [description, setDescription] = useState('');
  const [checklist, setChecklist] = useState('');

  const { data: incidents } = useApiData<Page<{ id: string; number: string; title: string; status: string }>>(
    () => api.get('/api/incidents', { open: 'true', limit: 100 }), []);
  const { data: assets } = useApiData<Page<{ id: string; name: string }>>(
    () => api.get('/api/assets', { limit: 200 }), []);
  const [incidentId, setIncidentId] = useState('');
  const [assetId, setAssetId] = useState('');

  async function submit() {
    let newId: string | undefined;
    const ok = await run(async () => {
      newId = (await api.post<{ id: string }>('/api/work-orders', {
        title: title.trim(),
        priority,
        description: description.trim() || undefined,
        incidentId: incidentId || undefined,
        assetId: assetId || undefined,
        checklist: checklist.split('\n').map((s) => s.trim()).filter(Boolean),
      })).id;
    }, 'Work order created');
    if (ok && newId) { onClose(); navigate(`/workorders/${newId}`); }
  }

  return (
    <Modal title="New work order" onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || title.trim().length < 3} onClick={submit}>
          {busy ? 'Creating…' : 'Create work order'}
        </button>
      </>}>
      <Field label="Title">
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} />
      </Field>
      <div className="grid cols-2">
        <Field label="Priority">
          <select className="select" value={priority} onChange={(e) => setPriority(e.target.value)}>
            <option value="low">Low</option><option value="medium">Medium</option>
            <option value="high">High</option><option value="urgent">Urgent</option>
          </select>
        </Field>
        <Field label="Linked incident" >
          <select className="select" value={incidentId} onChange={(e) => setIncidentId(e.target.value)}>
            <option value="">None</option>
            {(incidents?.rows ?? []).map((i) => <option key={i.id} value={i.id}>{i.number} — {i.title.slice(0, 40)}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Asset">
        <select className="select" value={assetId} onChange={(e) => setAssetId(e.target.value)}>
          <option value="">None</option>
          {(assets?.rows ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </Field>
      <Field label="Description">
        <textarea className="input" value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field label="Checklist" hint="One step per line.">
        <textarea className="input" value={checklist} onChange={(e) => setChecklist(e.target.value)} />
      </Field>
    </Modal>
  );
}