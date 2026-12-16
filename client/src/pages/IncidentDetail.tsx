import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useApiData, useStore } from '../store';
import {
  EmptyState, ErrorState, Field, Loading, Modal, SeverityChip,
  Shell, SlaChip, StatusPill, fmtDateTime, fmtDuration, timeAgo, useAction,
} from '../components';

const TRANSITIONS: Record<string, string[]> = {
  open: ['acknowledged', 'investigating'],
  acknowledged: ['investigating', 'mitigated'],
  investigating: ['mitigated'],
  mitigated: ['resolved', 'investigating'],
  resolved: ['closed', 'open'],
  closed: ['open'],
};

const EVENT_TONE: Record<string, string> = {
  status_changed: 't-status', resolved: 't-ok', closed: 't-ok',
  sla_note: 't-breach', escalated: 't-breach', reopened: 't-breach',
};

interface TimelineEvent {
  id: string; type: string; actor_id?: string | null; actor_name?: string | null;
  created_at: number;
  payload: { body?: string; to?: string; from?: string; level?: number; reason?: string; owner_id?: string | null; note?: string; [k: string]: unknown };
}

interface IncidentDetailData {
  id: string; number: string; title: string; description?: string | null;
  severity: string; status: string;
  owner_id?: string | null; owner_name?: string | null;
  asset_id?: string | null; site_id?: string | null;
  site_name?: string | null; asset_name?: string | null;
  escalation_level?: number; resolution_summary?: string | null;
  duplicate_of?: string | null;
  created_at: number; updated_at: number; version: number;
  acknowledged_at?: number | null; resolved_at?: number | null; closed_at?: number | null;
  affected_assets?: { asset_id: string; name: string; status: string; criticality?: string }[];
  work_order_count?: number;
  timeline: TimelineEvent[];
  work_orders: { id: string; number: string; title: string; status: string; priority?: string; assignee_id?: string | null; due_at?: number | null }[];
  sla?: {
    ackDueAt: number; resolveDueAt: number; ackState: string; resolveState: string;
    pausedAt: number | null; pausedAccumMs: number; ackAt: number | null; resolvedAt: number | null;
    escalationLevel: number; ackRemainingMs: number; resolveRemainingMs: number;
  } | null;
}

export function IncidentDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { can } = useStore();
  const { data, error, loading, reload } = useApiData<IncidentDetailData>(
    () => api.get(`/api/incidents/${id}`), [id]);
  const { run, busy } = useAction();
  const [pending, setPending] = useState<{ to: string } | null>(null);
  const [showEsc, setShowEsc] = useState(false);
  const [showWo, setShowWo] = useState(false);
  const [comment, setComment] = useState('');

  // Only triage-capable users may list members; avoid a guaranteed 403 otherwise.
  const users = useApiData<{ id: string; name: string; role: string }[]>(
    () => (can('incidents:triage') ? api.get('/api/admin/users') : Promise.resolve([])), []);

  const allowed = useMemo(() => (data ? TRANSITIONS[data.status] ?? [] : []), [data?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading && !data) return <Shell title="Incident"><Loading label="Loading incident" /></Shell>;
  if (error) return <Shell title="Incident"><ErrorState error={error} retry={reload} /></Shell>;
  if (!data) return null;
  const inc = data;
  const sla = inc.sla;

  async function postComment() {
    const text = comment.trim();
    if (!text) return;
    const ok = await run(() => api.post(`/api/incidents/${id}/comments`, { body: text }), 'Comment added');
    if (ok) { setComment(''); reload(); }
  }

  return (
    <Shell title={inc.number} crumb={<Link to="/incidents">Incidents</Link>} actions={
      <span className="flex">
        <SeverityChip severity={inc.severity} />
        <StatusPill status={inc.status} />
        {inc.escalation_level ? <span className="pill breach">escalation L{inc.escalation_level}</span> : null}
      </span>
    }>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(280px, 1fr)' }}>
        <div className="flex col" style={{ gap: 14 }}>
          <div className="panel">
            <div className="panel-body">
              <h2 className="mb-1">{inc.title}</h2>
              {inc.description ? <p className="text-dim" style={{ marginTop: 0, maxWidth: '78ch' }}>{inc.description}</p> : null}
              {inc.resolution_summary ? (
                <div className="panel mt-2" style={{ background: 'var(--ok-soft)', borderColor: 'var(--ok)' }}>
                  <div className="panel-body" style={{ padding: '10px 14px' }}>
                    <h3 style={{ color: 'var(--ok)' }}>Resolution</h3>
                    <p className="small" style={{ margin: '4px 0 0' }}>{inc.resolution_summary}</p>
                  </div>
                </div>
              ) : null}
              {inc.duplicate_of ? (
                <p className="small mt-2">
                  <Link to={`/incidents/${inc.duplicate_of}`}>Duplicate of another open incident</Link> — updates here propagate when the original closes.
                </p>
              ) : null}

              <div className="flex wrap mt-2">
                {allowed.map((to) => {
                  const perm = to === 'resolved' || to === 'closed' || to === 'open' ? 'incidents:resolve' : 'incidents:triage';
                  if (!can(perm)) return null;
                  const label = to === 'open' && inc.status !== 'open' ? 'Reopen' : `Move to ${to}`;
                  return (
                    <button key={to} className={`btn sm ${to === 'resolved' || to === 'closed' ? 'primary' : ''}`}
                      disabled={busy} onClick={() => setPending({ to })}>
                      {label}
                    </button>
                  );
                })}
                {can('incidents:triage') && inc.status !== 'closed' && (
                  <button className="btn sm" onClick={() => setShowEsc(true)}>Escalate…</button>
                )}
                {can('workorders:write') && inc.status !== 'closed' && (
                  <button className="btn sm" onClick={() => setShowWo(true)}>+ Work order</button>
                )}
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head"><h2>Timeline</h2></div>
            <div className="panel-body">
              <ul className="timeline">
                {inc.timeline.map((ev) => (
                  <li key={ev.id} className={EVENT_TONE[ev.type] ?? ''}>
                    <div className="t-head">
                      <strong>{ev.type.replaceAll('_', ' ')}</strong>
                      {ev.actor_name && <span className="text-muted small">by {ev.actor_name}</span>}
                      <span className="t-when" title={fmtDateTime(ev.created_at)}>{timeAgo(ev.created_at)}</span>
                    </div>
                    <div className="t-body">
                      {ev.type === 'comment' ? ev.payload.body : null}
                      {ev.type === 'status_changed' && `${ev.payload.from ?? '?'} → ${ev.payload.to ?? '?'}`}
                      {ev.type === 'escalated' && `level ${ev.payload.level}: ${ev.payload.reason ?? ''}`}
                      {ev.type === 'assigned' && 'assigned an owner'}
                      {ev.type === 'unassigned' && 'owner removed'}
                      {ev.type === 'duplicate_linked' && 'linked as a duplicate of an existing open incident'}
                      {ev.type === 'sla_note' && String(ev.payload.note ?? ev.payload.body ?? '')}
                      {ev.type === 'workorder_created' && <Link to={`/workorders/${String(ev.payload.work_order_id ?? '')}`}>work order {String(ev.payload.number ?? '')}</Link>}
                      {ev.type === 'severity_changed' && `${ev.payload.from ?? '?'} → ${ev.payload.to ?? '?'}`}
                      {ev.type === 'reopened' && String(ev.payload.note ?? ev.payload.reason ?? 'reopened')}
                      {!['comment', 'status_changed', 'escalated', 'assigned', 'unassigned', 'duplicate_linked', 'sla_note', 'workorder_created', 'severity_changed', 'reopened'].includes(ev.type) && (
                        <span className="text-muted">{JSON.stringify(ev.payload)}</span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              {can('incidents:write') && inc.status !== 'closed' && (
                <div className="flex mt-2">
                  <input className="input grow" placeholder="Add a comment…" value={comment}
                    aria-label="Add a comment"
                    onChange={(e) => setComment(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void postComment(); }} />
                  <button className="btn" disabled={busy || !comment.trim()} onClick={postComment}>Comment</button>
                </div>
              )}
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2>Work orders</h2><span className="spacer" />
              <span className="mono-tag">{inc.work_orders.length}</span>
            </div>
            {inc.work_orders.length === 0
              ? <EmptyState title="No work orders yet" hint={can('workorders:write') && inc.status !== 'closed' ? 'Create one to dispatch field work.' : undefined} />
              : (
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Number</th><th>Title</th><th>Status</th><th>Priority</th><th>Due</th></tr></thead>
                    <tbody>
                      {inc.work_orders.map((wo) => (
                        <tr key={wo.id} tabIndex={0} onClick={() => navigate(`/workorders/${wo.id}`)}
                          onKeyDown={(e) => { if (e.key === 'Enter') navigate(`/workorders/${wo.id}`); }}>
                          <td className="mono">{wo.number}</td>
                          <td className="title">{wo.title}</td>
                          <td><StatusPill status={wo.status} /></td>
                          <td>{wo.priority ?? '—'}</td>
                          <td className="mono">{fmtDateTime(wo.due_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </div>
        </div>

        <div className="flex col" style={{ gap: 14 }}>
          <div className="panel">
            <div className="panel-head"><h2>SLA</h2></div>
            <div className="panel-body">
              {sla ? (
                <dl className="kv">
                  <dt>Ack</dt>
                  <dd>
                    <SlaChip label="ack" dueAt={sla.ackDueAt} breached={sla.ackState === 'breached'} pausedAt={sla.pausedAt} />
                    {sla.ackAt ? <div className="small text-muted mt-1">met {fmtDateTime(sla.ackAt)}</div> : null}
                  </dd>
                  <dt>Resolve</dt>
                  <dd>
                    <SlaChip label="resolve" dueAt={sla.resolveDueAt} breached={sla.resolveState === 'breached'} pausedAt={sla.pausedAt} />
                    <div className="small text-muted mt-1">
                      {sla.pausedAt ? `paused ${fmtDuration(Date.now() - sla.pausedAt)} so far` : `${fmtDuration(sla.resolveRemainingMs)} remaining`}
                    </div>
                  </dd>
                  <dt>Level</dt><dd>{sla.escalationLevel}</dd>
                </dl>
              ) : <p className="text-muted small">No SLA policy is attached to this incident.</p>}
            </div>
          </div>

          <div className="panel">
            <div className="panel-head"><h2>Details</h2></div>
            <div className="panel-body">
              <dl className="kv">
                <dt>Site</dt><dd>{inc.site_name ?? '—'}</dd>
                <dt>Asset</dt>
                <dd>{inc.asset_id ? <Link to={`/assets/${inc.asset_id}`}>{inc.asset_name ?? inc.asset_id}</Link> : '—'}</dd>
                <dt>Created</dt><dd title={fmtDateTime(inc.created_at)}>{fmtDateTime(inc.created_at)}</dd>
                <dt>Updated</dt><dd>{timeAgo(inc.updated_at)}</dd>
                {inc.acknowledged_at ? <><dt>Acked</dt><dd>{fmtDateTime(inc.acknowledged_at)}</dd></> : null}
                {inc.resolved_at ? <><dt>Resolved</dt><dd>{fmtDateTime(inc.resolved_at)}</dd></> : null}
                {inc.closed_at ? <><dt>Closed</dt><dd>{fmtDateTime(inc.closed_at)}</dd></> : null}
              </dl>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head"><h2>Owner</h2></div>
            <div className="panel-body">
              {can('incidents:triage') ? (
                <select className="select" aria-label="Incident owner"
                  value={inc.owner_id ?? ''}
                  onChange={async (e) => {
                    await run(() => api.post(`/api/incidents/${id}/assign`, { ownerId: e.target.value || null }), 'Owner updated');
                    reload();
                  }}>
                  <option value="">Unassigned</option>
                  {(users.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.name} ({u.role.replaceAll('_', ' ')})</option>)}
                </select>
              ) : (
                <p className="small">{inc.owner_name ?? 'Unassigned'}</p>
              )}
              {inc.affected_assets && inc.affected_assets.length > 0 && (
                <>
                  <h3 className="mt-2">Affected assets</h3>
                  <ul className="small" style={{ margin: '4px 0 0', paddingLeft: 16 }}>
                    {inc.affected_assets.map((a) => (
                      <li key={a.asset_id}><Link to={`/assets/${a.asset_id}`}>{a.name}</Link> · {a.status}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {pending && (
        <TransitionModal inc={inc} to={pending.to} busy={busy} onClose={() => setPending(null)}
          onSubmit={async (body) => {
            const ok = await run(() => api.post(`/api/incidents/${id}/transitions`, body),
              `Moved to ${body.to.replaceAll('_', ' ')}`);
            if (ok) { setPending(null); reload(); }
          }} />
      )}
      {showEsc && (
        <EscalateModal onClose={() => setShowEsc(false)} current={inc.escalation_level ?? 0}
          onSubmit={async (level, reason) => {
            const ok = await run(() => api.post(`/api/incidents/${id}/escalations`, { level, reason }),
              level > 0 ? `Escalated to level ${level}` : 'Escalation cleared');
            if (ok) { setShowEsc(false); reload(); }
          }} />
      )}
      {showWo && (
        <WoFromIncidentModal inc={inc} onClose={() => setShowWo(false)}
          onSubmit={async (body) => {
            const ok = await run(() => api.post(`/api/incidents/${id}/work-orders`, body), 'Work order created');
            if (ok) { setShowWo(false); reload(); }
          }} />
      )}
    </Shell>
  );
}

function TransitionModal({ inc, to, busy, onClose, onSubmit }: {
  inc: IncidentDetailData; to: string; busy: boolean; onClose: () => void;
  onSubmit: (body: { to: string; note?: string; resolutionSummary?: string }) => void;
}) {
  const [summary, setSummary] = useState(inc.resolution_summary ?? '');
  const [note, setNote] = useState('');
  const reopening = to === 'open' && inc.status !== 'open';
  const needsSummary = to === 'resolved';
  return (
    <Modal title={`${reopening ? 'Reopen' : `Move to ${to}`}: ${inc.number}`} onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || (reopening && !note.trim()) || (needsSummary && !summary.trim())}
          onClick={() => onSubmit({ to, ...(needsSummary ? { resolutionSummary: summary.trim() } : {}), ...(reopening ? { note: note.trim() } : {}) })}>
          Confirm
        </button>
      </>}>
      {needsSummary && (
        <Field label="Resolution summary" hint="Required — describes how the incident was fixed.">
          <textarea className="input" value={summary} onChange={(e) => setSummary(e.target.value)} />
        </Field>
      )}
      {reopening && (
        <Field label="Reopen justification" hint="Required — the controlled-reopen policy records why this came back.">
          <textarea className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      )}
      {!needsSummary && !reopening && <p className="text-dim small">Move this incident to <strong>{to}</strong>. The move is recorded on the timeline.</p>}
    </Modal>
  );
}

function EscalateModal({ current, onClose, onSubmit }: {
  current: number; onClose: () => void; onSubmit: (level: number, reason: string) => void;
}) {
  const [level, setLevel] = useState(String(Math.min(current + 1, 3)));
  const [reason, setReason] = useState('');
  return (
    <Modal title="Escalate incident" onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={reason.trim().length < 3 || Number(level) === current}
          onClick={() => onSubmit(Number(level), reason.trim())}>Apply</button>
      </>}>
      <Field label="Escalation level" hint="Current level is " >
        <select className="select" value={level} onChange={(e) => setLevel(e.target.value)}>
          <option value="0">0 — normal</option>
          <option value="1">1 — manager attention</option>
          <option value="2">2 — leadership attention</option>
          <option value="3">3 — executive attention</option>
        </select>
      </Field>
      <Field label="Reason">
        <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this being escalated?" />
      </Field>
      <p className="small text-muted">Current level: {current}. Applying the same level is rejected by the server.</p>
    </Modal>
  );
}

function WoFromIncidentModal({ inc, onClose, onSubmit }: {
  inc: IncidentDetailData; onClose: () => void;
  onSubmit: (body: Record<string, unknown>) => void;
}) {
  const [title, setTitle] = useState(`Fix: ${inc.title}`.slice(0, 300));
  const [priority, setPriority] = useState('high');
  const [checklist, setChecklist] = useState('');
  return (
    <Modal title={`New work order for ${inc.number}`} onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={title.trim().length < 3}
          onClick={() => onSubmit({
            title: title.trim(), priority,
            checklist: checklist.split('\n').map((s) => s.trim()).filter(Boolean),
            assetId: inc.asset_id ?? null,
          })}>
          Create work order
        </button>
      </>}>
      <Field label="Title">
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} />
      </Field>
      <Field label="Priority">
        <select className="select" value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option value="low">Low</option><option value="medium">Medium</option>
          <option value="high">High</option><option value="urgent">Urgent</option>
        </select>
      </Field>
      <Field label="Checklist" hint="One step per line.">
        <textarea className="input" value={checklist} onChange={(e) => setChecklist(e.target.value)} />
      </Field>
    </Modal>
  );
}