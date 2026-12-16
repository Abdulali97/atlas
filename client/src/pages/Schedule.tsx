import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type AdminUser, type Page } from '../api';
import { useApiData, useStore } from '../store';
import {
  EmptyState, ErrorState, Field, Loading, Modal, Shell, StatusPill,
  fmtDate, fmtDateTime, timeAgo, useAction,
} from '../components';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function SchedulePage() {
  const { can } = useStore();
  const { data: users, error, loading } = useApiData<AdminUser[]>(() => api.get('/api/admin/users'), []);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const crew = (users ?? []).filter((u) => ['engineer', 'ops_manager', 'admin'].includes(u.role) && !u.disabled);
  const selected = crew.find((u) => u.id === selectedId) ?? crew[0] ?? null;

  if (loading && !users) return <Shell title="Scheduling"><Loading label="Loading crew" /></Shell>;
  if (error) return <Shell title="Scheduling"><ErrorState error={error} /></Shell>;

  return (
    <Shell title="Engineer scheduling" crumb="crew availability, time off and assignments">
      <div className="grid" style={{ gridTemplateColumns: 'minmax(240px, 1fr) minmax(0, 2fr)' }}>
        <div className="panel">
          <div className="panel-head"><h2>Crew</h2><span className="spacer" /><span className="mono-tag">{crew.length}</span></div>
          <div className="panel-body" style={{ padding: 8 }}>
            {crew.length === 0 && <EmptyState title="No crew members" />}
            {crew.map((u) => (
              <button key={u.id}
                className={`tree-row ${selected?.id === u.id ? 'selected' : ''}`}
                style={{ width: '100%', textAlign: 'left', background: 'none', border: 'none', font: 'inherit', color: 'inherit' }}
                onClick={() => setSelectedId(u.id)}>
                <span className="spacer" style={{ flex: 1 }}>
                  <strong>{u.name}</strong>
                  <span className="text-muted small"> · {u.role.replaceAll('_', ' ')}</span>
                </span>
                <span className={`pill ${u.active_work_orders ? 'warn' : 'neutral'}`}>{u.active_work_orders ?? 0} active</span>
              </button>
            ))}
          </div>
        </div>

        {selected && <EngineerPanel user={selected} canEdit={can('users:write')} />}
      </div>
    </Shell>
  );
}

function EngineerPanel({ user, canEdit }: { user: AdminUser; canEdit: boolean }) {
  const { run } = useAction();
  const [showTimeOff, setShowTimeOff] = useState(false);

  const availability = useApiData<{ weekday: number; available: boolean }[]>(
    () => api.get(`/api/admin/users/${user.id}/availability`), [user.id]);
  const timeOff = useApiData<{ id: string; start_at: number; end_at: number; reason?: string | null }[]>(
    () => api.get(`/api/admin/users/${user.id}/time-off`), [user.id]);
  const wos = useApiData<Page<{ id: string; number: string; title: string; status: string; priority: string; due_at?: number | null; created_at: number }>>(
    () => api.get('/api/work-orders', { assigneeId: user.id, limit: 50 }), [user.id]);

  const availMap = new Map((availability.data ?? []).map((r) => [r.weekday, r.available]));

  async function toggleDay(weekday: number) {
    if (!canEdit) return;
    const current = [...WEEKDAYS.keys()].filter((d) => availMap.get(d));
    const next = current.includes(weekday) ? current.filter((d) => d !== weekday) : [...current, weekday].sort();
    await run(() => api.put(`/api/admin/users/${user.id}/availability`, { weekdays: next }), 'Availability saved');
    availability.reload();
  }

  return (
    <div className="flex col" style={{ gap: 14 }}>
      <div className="panel">
        <div className="panel-head">
          <h2>{user.name}</h2>
          <span className="text-muted small">{user.email} · {user.region_name ?? 'all regions'}</span>
          <span className="spacer" />
          {canEdit && <button className="btn sm" onClick={() => setShowTimeOff(true)}>+ Time off</button>}
        </div>
        <div className="panel-body">
          <h3 className="mb-1">Weekly availability</h3>
          <div className="flex wrap" role="group" aria-label="Available weekdays">
            {WEEKDAYS.map((d, i) => {
              const on = availMap.get(i) ?? false;
              return (
                <button key={d} className={`btn sm ${on ? 'primary' : ''}`} disabled={!canEdit}
                  aria-pressed={on} onClick={() => toggleDay(i)}>
                  {d}
                </button>
              );
            })}
          </div>
          {(user.skills ?? []).length > 0 && (
            <>
              <h3 className="mt-2 mb-1">Skills</h3>
              <div className="flex wrap">
                {(user.skills ?? []).map((s) => (
                  <span className="pill info" key={s.name}>{s.name} · L{s.level}</span>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-head"><h2>Time off</h2></div>
        <div className="panel-body">
          {(timeOff.data ?? []).length === 0
            ? <p className="text-muted small">No planned absences.</p>
            : (
              <ul className="small" style={{ margin: 0, paddingLeft: 16 }}>
                {(timeOff.data ?? []).map((t) => (
                  <li key={t.id}>{fmtDate(t.start_at)} → {fmtDate(t.end_at)}{t.reason ? ` · ${t.reason}` : ''}</li>
                ))}
              </ul>
            )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-head"><h2>Assigned work orders</h2><span className="spacer" /><span className="mono-tag">{wos.data?.total ?? 0}</span></div>
        {wos.loading && !wos.data ? <Loading label="Loading assignments" /> : null}
        {wos.error ? <ErrorState error={wos.error} /> : null}
        {wos.data && (wos.data.rows.length === 0
          ? <EmptyState title="No work orders assigned" />
          : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Number</th><th>Title</th><th>Status</th><th>Priority</th><th>Due</th><th>Created</th></tr></thead>
                <tbody>
                  {wos.data.rows.map((wo) => (
                    <tr key={wo.id}>
                      <td className="mono"><Link to={`/workorders/${wo.id}`}>{wo.number}</Link></td>
                      <td className="title">{wo.title}</td>
                      <td><StatusPill status={wo.status} /></td>
                      <td>{wo.priority}</td>
                      <td className="mono">{fmtDate(wo.due_at)}</td>
                      <td className="text-muted small">{timeAgo(wo.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
      </div>

      {showTimeOff && (
        <TimeOffModal userId={user.id} onClose={() => setShowTimeOff(false)}
          onSaved={() => { setShowTimeOff(false); timeOff.reload(); }} />
      )}
    </div>
  );
}

function TimeOffModal({ userId, onClose, onSaved }: { userId: string; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction();
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [reason, setReason] = useState('');
  const valid = start && end && new Date(end).getTime() > new Date(start).getTime();
  return (
    <Modal title="Record time off" onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !valid}
          onClick={() => run(async () => {
            await api.post(`/api/admin/users/${userId}/time-off`, {
              startAt: new Date(start).getTime(),
              endAt: new Date(end).getTime(),
              reason: reason.trim() || undefined,
            });
            onSaved();
          }, 'Time off recorded')}>
          Save
        </button>
      </>}>
      <div className="grid cols-2">
        <Field label="Starts">
          <input className="input" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field label="Ends">
          <input className="input" type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
        </Field>
      </div>
      <Field label="Reason" hint="Optional — visible to dispatchers.">
        <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      {start && end && !valid && <p className="small" style={{ color: 'var(--breach)' }}>End must be after start.</p>}
      <p className="small text-muted">Stored as {fmtDateTime(Date.now())}-anchored epoch timestamps by the server.</p>
    </Modal>
  );
}