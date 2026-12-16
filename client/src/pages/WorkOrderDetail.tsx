import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, newIdempotencyKey } from '../api';
import { useApiData, useStore } from '../store';
import {
  EmptyState, ErrorState, Field, Loading, Modal, SeverityChip, Shell,
  StatusPill, fmtDateTime, timeAgo, useAction,
} from '../components';

const WO_TRANSITIONS: Record<string, string[]> = {
  draft: ['assigned', 'cancelled'],
  assigned: ['scheduled', 'in_progress', 'cancelled'],
  scheduled: ['in_progress', 'assigned', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: ['approved', 'rejected'],
  approved: [],
  rejected: ['assigned', 'in_progress', 'cancelled'],
  cancelled: [],
};

const PRIORITY_TONE: Record<string, string> = { urgent: 'breach', high: 'warn', medium: 'info', low: 'neutral' };

interface WoData {
  id: string; number: string; title: string; description?: string | null;
  status: string; priority: string; version: number;
  incident_id?: string | null; asset_id?: string | null;
  assignee_id?: string | null; due_at?: number | null;
  scheduled_start?: number | null; scheduled_end?: number | null;
  created_at: number; completed_at?: number | null; approved_at?: number | null;
  rejection_reason?: string | null; cancellation_reason?: string | null;
  completion_notes?: string | null;
  assignee?: { id: string; name: string; email: string } | null;
  incident?: { id: string; number: string; title: string; severity: string; status: string } | null;
  asset?: { id: string; name: string; category?: string } | null;
  required_skills?: string[];
  checklist?: { id: string; label: string; done: number | boolean; done_by_name?: string | null; position?: number }[];
  evidence?: { id: string; kind: string; label: string; data: string; created_at: number; created_by?: string | null }[];
  reservations?: { id: string; product_id: string; sku?: string; product_name?: string; warehouse_id: string; warehouse_name?: string; qty: number; status: string; created_at: number }[];
  history?: { id: string; from_status: string; to_status: string; note?: string | null; at: number; actor_name?: string | null }[];
}

interface Recommendation {
  userId: string; name: string; score: number;
  factors: { name: string; points: number; detail: string }[];
  activeWorkOrderCount: number; skillCoverage: number;
}

export function WorkOrderDetailPage() {
  const { id = '' } = useParams();
  const { can } = useStore();
  const { data, error, loading, reload } = useApiData<WoData>(() => api.get(`/api/work-orders/${id}`), [id]);
  const { run, busy } = useAction();
  const [pending, setPending] = useState<string | null>(null);
  const [showReserve, setShowReserve] = useState(false);
  const [recs, setRecs] = useState<Recommendation[] | null>(null);
  const [recsLoading, setRecsLoading] = useState(false);

  const allowed = useMemo(() => (data ? WO_TRANSITIONS[data.status] ?? [] : []), [data?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  async function loadRecs() {
    setRecsLoading(true);
    try {
      const res = await api.get<{ recommendations: Recommendation[] }>(`/api/work-orders/${id}/recommendations`);
      setRecs(res.recommendations);
    } catch { setRecs([]); }
    finally { setRecsLoading(false); }
  }

  if (loading && !data) return <Shell title="Work order"><Loading label="Loading work order" /></Shell>;
  if (error) return <Shell title="Work order"><ErrorState error={error} retry={reload} /></Shell>;
  if (!data) return null;
  const wo = data;

  return (
    <Shell title={wo.number} crumb={<Link to="/workorders">Work orders</Link>} actions={
      <span className="flex">
        <StatusPill status={wo.status} />
        <span className={`pill ${PRIORITY_TONE[wo.priority] ?? 'neutral'}`}>{wo.priority}</span>
      </span>
    }>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(300px, 1fr)' }}>
        <div className="flex col" style={{ gap: 14 }}>
          <div className="panel">
            <div className="panel-body">
              <h2 className="mb-1">{wo.title}</h2>
              {wo.description ? <p className="text-dim" style={{ marginTop: 0, maxWidth: '78ch' }}>{wo.description}</p> : null}
              {wo.completion_notes ? (
                <div className="panel mt-2" style={{ background: 'var(--ok-soft)', borderColor: 'var(--ok)' }}>
                  <div className="panel-body" style={{ padding: '10px 14px' }}>
                    <h3 style={{ color: 'var(--ok)' }}>Completion notes</h3>
                    <p className="small" style={{ margin: '4px 0 0' }}>{wo.completion_notes}</p>
                  </div>
                </div>
              ) : null}
              {wo.rejection_reason ? (
                <p className="small mt-2" style={{ color: 'var(--breach)' }}>Rejected: {wo.rejection_reason}</p>
              ) : null}

              <div className="flex wrap mt-2">
                {allowed.map((to) => {
                  const perm = to === 'completed' || to === 'in_progress' ? 'workorders:execute'
                    : to === 'approved' || to === 'rejected' ? 'workorders:approve' : 'workorders:write';
                  if (!can(perm)) return null;
                  return (
                    <button key={to} className={`btn sm ${to === 'approved' || to === 'completed' ? 'primary' : ''}`}
                      disabled={busy} onClick={() => setPending(to)}>
                      {to === 'approved' ? 'Approve' : to === 'rejected' ? 'Reject…' : to === 'cancelled' ? 'Cancel…' : `Move to ${to.replaceAll('_', ' ')}`}
                    </button>
                  );
                })}
                {can('inventory:write') && ['draft', 'assigned', 'scheduled', 'in_progress'].includes(wo.status) && (
                  <button className="btn sm" onClick={() => setShowReserve(true)}>Reserve parts…</button>
                )}
                {can('workorders:assign') && ['draft', 'assigned', 'scheduled', 'rejected'].includes(wo.status) && (
                  <button className="btn sm" disabled={recsLoading} onClick={loadRecs}>
                    {recsLoading ? 'Scoring…' : recs ? 'Hide recommendations' : 'Suggest engineers'}
                  </button>
                )}
              </div>
            </div>
          </div>

          {recs && (
            <div className="panel">
              <div className="panel-head"><h2>Engineer recommendations</h2><span className="spacer" /><span className="mono-tag">deterministic scoring</span></div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {recs.length === 0 && <p className="text-muted small">No eligible engineers found.</p>}
                {recs.slice(0, 5).map((r, i) => (
                  <div key={r.userId} className="panel" style={{ background: 'var(--bg-raised)' }}>
                    <div className="panel-body" style={{ padding: '10px 14px' }}>
                      <div className="flex">
                        <strong>{i + 1}. {r.name}</strong>
                        <span className="pill info mono">{r.score} pts</span>
                        <span className="text-muted small">{r.activeWorkOrderCount} active WO{r.activeWorkOrderCount === 1 ? '' : 's'} · skills {Math.round(r.skillCoverage * 100)}%</span>
                        <span className="spacer" />
                        {can('workorders:assign') && (
                          <button className="btn sm" disabled={busy}
                            onClick={() => run(() => api.post(`/api/work-orders/${id}/assign`, { assigneeId: r.userId }), `Assigned to ${r.name}`).then((ok) => ok && reload())}>
                            Assign
                          </button>
                        )}
                      </div>
                      <ul className="small text-dim" style={{ margin: '6px 0 0', paddingLeft: 16 }}>
                        {r.factors.map((f, j) => (
                          <li key={j}>{f.detail} <span className="mono-tag">({f.points >= 0 ? '+' : ''}{f.points})</span></li>
                        ))}
                      </ul>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="panel">
            <div className="panel-head">
              <h2>Checklist</h2><span className="spacer" />
              <span className="mono-tag">
                {(wo.checklist ?? []).filter((c) => c.done).length}/{wo.checklist?.length ?? 0}
              </span>
            </div>
            <div className="panel-body">
              {(wo.checklist ?? []).length === 0
                ? <EmptyState title="No checklist steps" />
                : (
                  <ul className="checklist">
                    {(wo.checklist ?? []).map((c) => (
                      <li key={c.id} className={c.done ? 'done' : ''}>
                        <input type="checkbox" checked={!!c.done} aria-label={c.label}
                          disabled={busy || !can('workorders:execute')}
                          onChange={async (e) => {
                            await run(() => api.patch(`/api/work-orders/${id}/checklist/${c.id}`, { done: e.target.checked }));
                            reload();
                          }} />
                        <span className="ck-text">{c.label}</span>
                        {c.done_by_name && <span className="mono-tag">{c.done_by_name}</span>}
                        {can('workorders:write') && !['approved', 'cancelled'].includes(wo.status) && (
                          <button className="btn ghost sm" aria-label={`Remove step ${c.label}`}
                            onClick={() => run(() => api.del(`/api/work-orders/${id}/checklist/${c.id}`)).then((ok) => ok && reload())}>✕</button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              {can('workorders:write') && !['approved', 'cancelled', 'completed'].includes(wo.status) && (
                <AddChecklistItem woId={id} onAdded={reload} />
              )}
            </div>
          </div>

          <div className="panel">
            <div className="panel-head"><h2>Parts &amp; reservations</h2></div>
            <div className="panel-body">
              {(wo.reservations ?? []).length === 0
                ? <p className="text-muted small">No parts reserved for this job.</p>
                : (
                  <div className="table-wrap">
                    <table className="data">
                      <thead><tr><th>SKU</th><th>Product</th><th>Warehouse</th><th className="num">Qty</th><th>Status</th><th /></tr></thead>
                      <tbody>
                        {(wo.reservations ?? []).map((r) => (
                          <tr key={r.id}>
                            <td className="mono">{r.sku}</td>
                            <td>{r.product_name}</td>
                            <td>{r.warehouse_name}</td>
                            <td className="num">{r.qty}</td>
                            <td><StatusPill status={r.status} /></td>
                            <td className="right">
                              {r.status === 'active' && can('inventory:write') && (
                                <button className="btn sm" disabled={busy}
                                  onClick={() => run(() => api.post(`/api/reservations/${r.id}/release`, {}, { 'Idempotency-Key': newIdempotencyKey() }), 'Reservation released').then((ok) => ok && reload())}>
                                  Release
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
            </div>
          </div>
        </div>

        <div className="flex col" style={{ gap: 14 }}>
          <div className="panel">
            <div className="panel-head"><h2>Details</h2></div>
            <div className="panel-body">
              <dl className="kv">
                <dt>Assignee</dt><dd>{wo.assignee?.name ?? '—'}</dd>
                <dt>Incident</dt>
                <dd>{wo.incident ? <Link to={`/incidents/${wo.incident.id}`}>{wo.incident.number} <SeverityChip severity={wo.incident.severity} /></Link> : '—'}</dd>
                <dt>Asset</dt>
                <dd>{wo.asset ? <Link to={`/assets/${wo.asset.id}`}>{wo.asset.name}</Link> : '—'}</dd>
                <dt>Due</dt><dd>{wo.due_at ? fmtDateTime(wo.due_at) : '—'}</dd>
                <dt>Scheduled</dt>
                <dd>{wo.scheduled_start ? `${fmtDateTime(wo.scheduled_start)} → ${fmtDateTime(wo.scheduled_end)}` : '—'}</dd>
                <dt>Created</dt><dd>{timeAgo(wo.created_at)}</dd>
                <dt>Version</dt><dd>{wo.version}</dd>
              </dl>
              {wo.required_skills && wo.required_skills.length > 0 && (
                <div className="flex wrap mt-2">
                  {wo.required_skills.map((s) => <span className="pill neutral" key={s}>{s}</span>)}
                </div>
              )}
            </div>
          </div>

          <div className="panel">
            <div className="panel-head"><h2>Evidence</h2></div>
            <div className="panel-body">
              {(wo.evidence ?? []).length === 0
                ? <p className="text-muted small">Nothing recorded yet.</p>
                : (
                  <ul className="timeline">
                    {(wo.evidence ?? []).map((ev) => (
                      <li key={ev.id}>
                        <div className="t-head">
                          <strong>{ev.kind}</strong>
                          <span className="t-when" title={fmtDateTime(ev.created_at)}>{timeAgo(ev.created_at)}</span>
                        </div>
                        <div className="t-body">{ev.label}{ev.kind !== 'photo' && ev.kind !== 'document' ? ` — ${ev.data}` : ''}</div>
                      </li>
                    ))}
                  </ul>
                )}
              {can('workorders:execute') && ['in_progress', 'completed'].includes(wo.status) && (
                <AddEvidence woId={id} onAdded={reload} />
              )}
            </div>
          </div>

          <div className="panel">
            <div className="panel-head"><h2>History</h2></div>
            <div className="panel-body">
              <ul className="timeline">
                {(wo.history ?? []).map((h) => (
                  <li key={h.id} className={h.to_status === 'completed' || h.to_status === 'approved' ? 't-ok' : h.to_status === 'rejected' ? 't-breach' : ''}>
                    <div className="t-head">
                      <strong>{h.from_status} → {h.to_status}</strong>
                      {h.actor_name && <span className="text-muted small">by {h.actor_name}</span>}
                      <span className="t-when">{timeAgo(h.at)}</span>
                    </div>
                    {h.note ? <div className="t-body">{h.note}</div> : null}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>

      {pending && (
        <WoTransitionModal wo={wo} to={pending} busy={busy} onClose={() => setPending(null)}
          onSubmit={async (body) => {
            const ok = await run(() => api.post(`/api/work-orders/${id}/transitions`, body),
              `Moved to ${body.to.replaceAll('_', ' ')}`);
            if (ok) { setPending(null); reload(); }
          }} />
      )}
      {showReserve && <ReserveModal woId={id} onClose={() => setShowReserve(false)} onDone={reload} />}
    </Shell>
  );
}

function AddChecklistItem({ woId, onAdded }: { woId: string; onAdded: () => void }) {
  const { run } = useAction();
  const [label, setLabel] = useState('');
  return (
    <div className="flex mt-2">
      <input className="input grow" placeholder="Add a step…" aria-label="New checklist step" value={label}
        onChange={(e) => setLabel(e.target.value)}
        onKeyDown={async (e) => {
          if (e.key === 'Enter' && label.trim()) {
            const ok = await run(() => api.post(`/api/work-orders/${woId}/checklist`, { label: label.trim() }), 'Step added');
            if (ok) { setLabel(''); onAdded(); }
          }
        }} />
      <button className="btn" disabled={!label.trim()}
        onClick={async () => {
          const ok = await run(() => api.post(`/api/work-orders/${woId}/checklist`, { label: label.trim() }), 'Step added');
          if (ok) { setLabel(''); onAdded(); }
        }}>Add</button>
    </div>
  );
}

function AddEvidence({ woId, onAdded }: { woId: string; onAdded: () => void }) {
  const { run } = useAction();
  const [kind, setKind] = useState('note');
  const [label, setLabel] = useState('');
  const [dataText, setDataText] = useState('');
  return (
    <div className="flex col mt-2" style={{ gap: 8 }}>
      <div className="flex">
        <select className="select" value={kind} aria-label="Evidence kind" onChange={(e) => setKind(e.target.value)}>
          <option value="note">Note</option><option value="photo">Photo</option>
          <option value="document">Document</option><option value="measurement">Measurement</option>
        </select>
        <input className="input grow" placeholder="Label" aria-label="Evidence label" value={label} onChange={(e) => setLabel(e.target.value)} />
      </div>
      <textarea className="input" placeholder={kind === 'photo' || kind === 'document' ? 'Reference / URL' : 'Details'} aria-label="Evidence details" value={dataText} onChange={(e) => setDataText(e.target.value)} />
      <button className="btn sm" disabled={!label.trim() || !dataText.trim()}
        onClick={async () => {
          const ok = await run(() => api.post(`/api/work-orders/${woId}/evidence`, { kind, label: label.trim(), data: dataText.trim() }), 'Evidence recorded');
          if (ok) { setLabel(''); setDataText(''); onAdded(); }
        }}>Record evidence</button>
    </div>
  );
}

interface WoTransitionBody {
  to: string;
  assigneeId?: string;
  completionNotes?: string;
  rejectionReason?: string;
  cancellationReason?: string;
}

function WoTransitionModal({ wo, to, busy, onClose, onSubmit }: {
  wo: WoData; to: string; busy: boolean; onClose: () => void;
  onSubmit: (body: WoTransitionBody) => void;
}) {
  const { can } = useStore();
  const [notes, setNotes] = useState('');
  const [assigneeId, setAssigneeId] = useState(wo.assignee_id ?? '');
  const needs = to === 'rejected' || to === 'cancelled';
  const requiresAssignee = to === 'assigned' && !wo.assignee_id;
  // Only the assignee picker needs the member directory; roles without
  // users:read would get a 403, so skip the fetch for them entirely.
  const users = useApiData<{ id: string; name: string; role: string }[]>(
    () => (requiresAssignee && can('users:read') ? api.get('/api/admin/users') : Promise.resolve([])),
    [requiresAssignee]);

  const disabled = busy
    || (needs && notes.trim().length < 3)
    || (to === 'completed' && !notes.trim())
    || requiresAssignee;

  return (
    <Modal title={`${to === 'approved' ? 'Approve' : to === 'rejected' ? 'Reject' : to === 'cancelled' ? 'Cancel' : `Move to ${to.replaceAll('_', ' ')}`} — ${wo.number}`} onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Back</button>
        <button className="btn primary" disabled={disabled}
          onClick={() => onSubmit({
            to,
            ...(requiresAssignee ? { assigneeId } : {}),
            ...(to === 'completed' ? { completionNotes: notes.trim() } : {}),
            ...(to === 'rejected' ? { rejectionReason: notes.trim() } : {}),
            ...(to === 'cancelled' ? { cancellationReason: notes.trim() } : {}),
          })}>
          Confirm
        </button>
      </>}>
      {requiresAssignee && (
        <Field label="Assignee" hint="Work orders must have an engineer before dispatch.">
          <select className="select" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
            <option value="">Choose…</option>
            {(users.data ?? []).filter((u) => ['engineer', 'ops_manager', 'admin'].includes(u.role))
              .map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Field>
      )}
      {requiresAssignee && !can('users:read') && (
        <p className="small text-muted">Your role cannot browse the member directory, so the assignee picker is empty — ask an administrator to assign this work order.</p>
      )}
      {(to === 'completed' || needs) && (
        <Field label={to === 'completed' ? 'Completion notes' : to === 'rejected' ? 'Rejection reason' : 'Cancellation reason'}
          hint={to === 'completed' ? 'Summarize the work performed.' : 'Required — recorded in history and the audit log.'}>
          <textarea className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      )}
      {to === 'approved' && (
        <p className="text-dim small">Approval closes the quality gate: the supervisor confirms the completed work. This cannot be undone.</p>
      )}
      {!['completed', 'rejected', 'cancelled', 'approved'].includes(to) && !requiresAssignee && (
        <p className="text-dim small">Move this work order to <strong>{to.replaceAll('_', ' ')}</strong>.</p>
      )}
    </Modal>
  );
}

function ReserveModal({ woId, onClose, onDone }: { woId: string; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction();
  const [warehouseId, setWarehouseId] = useState('');
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('1');
  const warehouses = useApiData<{ id: string; name: string }[]>(() => api.get('/api/warehouses'), []);
  const products = useApiData<{ rows: { id: string; sku: string; name: string }[] }>(() => api.get('/api/products', { limit: 200 }), []);
  const stock = useApiData<{ rows: { product_id: string; warehouse_id: string; on_hand: number; reserved: number; sku: string }[] }>(
    () => api.get('/api/stock', { limit: 200 }), []);

  const available = useMemo(() => {
    const row = (stock.data?.rows ?? []).find((s) => s.product_id === productId && s.warehouse_id === warehouseId);
    return row ? row.on_hand - row.reserved : null;
  }, [stock.data, productId, warehouseId]);

  return (
    <Modal title="Reserve parts" onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !warehouseId || !productId || Number(qty) < 1}
          onClick={async () => {
            const ok = await run(() => api.post(`/api/work-orders/${woId}/reservations`, {
              lines: [{ warehouseId, productId, qty: Number(qty) }],
            }, { 'Idempotency-Key': newIdempotencyKey() }), 'Parts reserved');
            if (ok) { onClose(); onDone(); }
          }}>
          {busy ? 'Reserving…' : 'Reserve'}
        </button>
      </>}>
      <Field label="Warehouse">
        <select className="select" value={warehouseId} aria-label="Warehouse" onChange={(e) => setWarehouseId(e.target.value)}>
          <option value="">Choose…</option>
          {(warehouses.data ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
      </Field>
      <Field label="Product">
        <select className="select" value={productId} aria-label="Product" onChange={(e) => setProductId(e.target.value)}>
          <option value="">Choose…</option>
          {(products.data?.rows ?? []).map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>)}
        </select>
      </Field>
      <Field label="Quantity" hint={available === null ? undefined : `${available} available (on hand minus reserved)`}>
        <input className="input" type="number" min={1} aria-label="Quantity" value={qty} onChange={(e) => setQty(e.target.value)} />
      </Field>
      <p className="small text-muted">Reservations are atomic: the server guarantees stock can never go negative, even under concurrent requests.</p>
    </Modal>
  );
}