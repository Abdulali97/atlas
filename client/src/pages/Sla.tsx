import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type Page } from '../api';
import { useApiData, useStore } from '../store';
import {
  DataTable, EmptyState, ErrorState, Field, Loading, Modal, Pagination,
  SeverityChip, Shell, SlaChip, StatusPill, fmtDateTime, fmtDuration, useAction, type Column,
} from '../components';

interface BoardRow {
  incident_id: string; number: string; title: string; severity: string; status: string;
  created_at: number; escalation_level: number;
  ack_due_at: number; resolve_due_at: number;
  ack_state: string; resolve_state: string;
  paused_at: number | null; ack_at: number | null; resolved_at: number | null;
  ack_remaining_ms: number; resolve_remaining_ms: number;
  effective_paused: boolean; bucket: string;
}

interface PolicyRow {
  severity: string; configured?: boolean | number;
  ack_minutes: number; resolve_minutes: number;
  pause_allowed?: number | boolean; pause_on_status?: string; escalation_minutes: number;
}

const BUCKETS = ['', 'breached', 'at_risk', 'paused', 'pending', 'met'] as const;
const BUCKET_LABEL: Record<string, string> = {
  '': 'All', breached: 'Breached', at_risk: 'At risk', paused: 'Paused', pending: 'Pending', met: 'Met',
};

export function SlaPage() {
  const { can } = useStore();
  const navigate = useNavigate();
  const [bucket, setBucket] = useState('');
  const [severity, setSeverity] = useState('');
  const [openOnly, setOpenOnly] = useState(true);
  const [page, setPage] = useState(1);
  const [editPolicy, setEditPolicy] = useState<PolicyRow | null>(null);
  const pageSize = 20;

  const query = useMemo(() => {
    const q: Record<string, string | number> = { limit: pageSize, offset: (page - 1) * pageSize, openOnly: openOnly ? 'true' : 'false' };
    if (bucket) q.state = bucket;
    if (severity) q.severity = severity;
    return q;
  }, [bucket, severity, openOnly, page]);

  const board = useApiData<Page<BoardRow> & { stats: Record<string, number> }>(
    () => api.get('/api/sla/board', query), [JSON.stringify(query)]);
  const policies = useApiData<PolicyRow[]>(() => api.get('/api/admin/sla-policies'), []);

  const columns: Column<BoardRow>[] = [
    { key: 'number', header: 'ID', render: (r) => <span className="mono">{r.number}</span> },
    { key: 'sev', header: 'Sev', render: (r) => <SeverityChip severity={r.severity} /> },
    { key: 'title', header: 'Incident', render: (r) => <span className="title">{r.title}</span> },
    { key: 'status', header: 'Status', render: (r) => <StatusPill status={r.status} /> },
    {
      key: 'ack', header: 'Ack SLA',
      render: (r) => <SlaChip label="ack" dueAt={r.ack_due_at} breached={r.ack_state === 'breached'} pausedAt={r.paused_at} />,
    },
    {
      key: 'resolve', header: 'Resolve SLA',
      render: (r) => <SlaChip label="resolve" dueAt={r.resolve_due_at} breached={r.resolve_state === 'breached'} pausedAt={r.paused_at} />,
    },
    {
      key: 'left', header: 'Remaining',
      render: (r) => (
        <span className="mono" title={`Resolve due ${fmtDateTime(r.resolve_due_at)}`}>
          {r.effective_paused ? 'paused' : fmtDuration(r.resolve_remaining_ms)}
        </span>
      ),
    },
    {
      key: 'esc', header: 'Escalation',
      render: (r) => (r.escalation_level > 0 ? <span className="pill breach">L{r.escalation_level}</span> : <span className="text-muted">—</span>),
    },
  ];

  return (
    <Shell title="SLA monitoring">
      {board.data && (
        <div className="grid cols-4 mb-2">
          {(['breached', 'at_risk', 'paused', 'pending'] as const).map((k) => (
            <button key={k} className={`panel stat ${k === 'breached' ? 'breach' : k === 'at_risk' ? 'warn' : ''}`}
              style={{ cursor: 'pointer', border: bucket === k ? '1px solid var(--accent)' : undefined, textAlign: 'left' }}
              onClick={() => { setBucket(bucket === k ? '' : k); setPage(1); }}
              aria-pressed={bucket === k}>
              <span className="label">{BUCKET_LABEL[k]!}</span>
              <span className="value">{board.data!.stats[k] ?? 0}</span>
            </button>
          ))}
        </div>
      )}

      <div className="toolbar">
        <div className="tabs" style={{ margin: 0, borderBottom: 'none' }} role="tablist" aria-label="SLA bucket">
          {BUCKETS.map((b) => (
            <button key={b} role="tab" aria-selected={bucket === b}
              className={`tab ${bucket === b ? 'active' : ''}`}
              onClick={() => { setBucket(b); setPage(1); }}>
              {BUCKET_LABEL[b]}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <label className="flex small text-dim nowrap">
          <input type="checkbox" checked={openOnly} onChange={(e) => { setOpenOnly(e.target.checked); setPage(1); }} />
          Open incidents only
        </label>
        <select className="select" value={severity} aria-label="Severity filter"
          onChange={(e) => { setSeverity(e.target.value); setPage(1); }}>
          <option value="">All severities</option>
          <option value="sev1">Sev 1</option><option value="sev2">Sev 2</option>
          <option value="sev3">Sev 3</option><option value="sev4">Sev 4</option>
        </select>
      </div>

      <div className="panel">
        {board.loading && !board.data ? <Loading label="Loading SLA board" /> : null}
        {board.error ? <ErrorState error={board.error} retry={board.reload} /> : null}
        {board.data && (
          <>
            <DataTable
              rows={board.data.rows}
              columns={columns}
              onRowClick={(r) => navigate(`/incidents/${r.incident_id}`)}
              rowClass={(r) => (r.bucket === 'breached' ? 'row-breach' : r.bucket === 'at_risk' ? 'row-warn' : undefined)}
              empty={<EmptyState title="Nothing in this bucket" hint="SLA states update as the scan job runs and incidents progress." />}
            />
            <div style={{ padding: '0 12px 10px' }}>
              <Pagination page={page} pageSize={pageSize} total={board.data.total} onPage={setPage} />
            </div>
          </>
        )}
      </div>

      <div className="panel mt-3">
        <div className="panel-head">
          <h2>SLA policies</h2>
          <span className="spacer" />
          <span className="mono-tag">per severity · pause on {policies.data?.[0]?.pause_on_status ?? 'mitigated'}</span>
        </div>
        {policies.loading && !policies.data ? <Loading label="Loading policies" /> : null}
        {policies.error ? <ErrorState error={policies.error} /> : null}
        {policies.data && (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr><th>Severity</th><th className="num">Ack (min)</th><th className="num">Resolve (min)</th><th className="num">Escalate after (min)</th><th>Pause</th><th>Source</th><th /></tr>
              </thead>
              <tbody>
                {policies.data.map((p) => (
                  <tr key={p.severity} style={{ cursor: 'default' }}>
                    <td><SeverityChip severity={p.severity} /></td>
                    <td className="num">{p.ack_minutes}</td>
                    <td className="num">{p.resolve_minutes}</td>
                    <td className="num">{p.escalation_minutes}</td>
                    <td>{Number(p.pause_allowed) ? `on ${p.pause_on_status ?? 'mitigated'}` : 'not allowed'}</td>
                    <td>{p.configured ? <span className="pill info">org policy</span> : <span className="pill neutral">built-in default</span>}</td>
                    <td className="right">
                      {can('org:write') && <button className="btn sm" onClick={() => setEditPolicy(p)}>Edit</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {editPolicy && (
        <PolicyModal policy={editPolicy} onClose={() => setEditPolicy(null)}
          onSaved={() => { setEditPolicy(null); policies.reload(); }} />
      )}
    </Shell>
  );
}

function PolicyModal({ policy, onClose, onSaved }: { policy: PolicyRow; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction();
  const [ack, setAck] = useState(String(policy.ack_minutes));
  const [resolve, setResolve] = useState(String(policy.resolve_minutes));
  const [escalation, setEscalation] = useState(String(policy.escalation_minutes));
  const [pauseAllowed, setPauseAllowed] = useState(Boolean(Number(policy.pause_allowed ?? 1)));
  const [pauseOn, setPauseOn] = useState(policy.pause_on_status ?? 'mitigated');
  return (
    <Modal title={`SLA policy — ${policy.severity}`} onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy}
          onClick={() => run(() => api.put(`/api/admin/sla-policies/${policy.severity}`, {
            ackMinutes: Number(ack), resolveMinutes: Number(resolve),
            pauseAllowed, pauseOnStatus: pauseOn, escalationMinutes: Number(escalation),
          }), 'Policy saved').then((ok) => ok && onSaved())}>
          Save policy
        </button>
      </>}>
      <div className="grid cols-3">
        <Field label="Ack minutes"><input className="input" type="number" min={1} value={ack} onChange={(e) => setAck(e.target.value)} /></Field>
        <Field label="Resolve minutes"><input className="input" type="number" min={1} value={resolve} onChange={(e) => setResolve(e.target.value)} /></Field>
        <Field label="Escalate after (min)"><input className="input" type="number" min={1} value={escalation} onChange={(e) => setEscalation(e.target.value)} /></Field>
      </div>
      <Field label="Pause behaviour">
        <div className="flex">
          <label className="flex small"><input type="checkbox" checked={pauseAllowed} onChange={(e) => setPauseAllowed(e.target.checked)} /> Pause allowed</label>
          <select className="select" value={pauseOn} onChange={(e) => setPauseOn(e.target.value)} aria-label="Pause on status">
            <option value="mitigated">On mitigated</option>
            <option value="investigating">On investigating</option>
          </select>
        </div>
      </Field>
      <p className="small text-muted">Changes apply to new incidents; in-flight incidents keep the deadlines they were created with.</p>
    </Modal>
  );
}