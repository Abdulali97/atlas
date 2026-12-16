import { useState } from 'react';
import { api, type AdminUser } from '../api';
import { useApiData, useStore } from '../store';
import {
  DataTable, EmptyState, ErrorState, Field, Loading, Modal, Shell,
  StatusPill, fmtDateTime, timeAgo, useAction, type Column,
} from '../components';

const ROLES = ['admin', 'ops_manager', 'dispatcher', 'engineer', 'inventory_manager', 'auditor'];

interface JobsData {
  stats: Record<string, number>;
  dead: { id: string; type: string; org_id?: string | null; attempts: number; max_attempts: number; last_error?: string | null; updated_at?: number }[];
  recent: { id: string; type: string; status: string; attempts: number; max_attempts: number; run_at: number; last_error?: string | null; created_at: number }[];
}

export function AdminPage() {
  const { can, session, refreshSession } = useStore();
  const [showNew, setShowNew] = useState(false);
  const [skillUser, setSkillUser] = useState<AdminUser | null>(null);

  const overview = useApiData<{ org: { id: string; name: string; slug: string }; counts: Record<string, number> }>(
    () => api.get('/api/admin/overview'), []);
  const users = useApiData<AdminUser[]>(() => api.get('/api/admin/users'), []);
  const skills = useApiData<{ id: string; name: string }[]>(() => api.get('/api/admin/skills'), []);
  const jobs = useApiData<JobsData>(() => api.get('/api/admin/jobs'), []);
  const { run } = useAction();

  const columns: Column<AdminUser>[] = [
    {
      key: 'name', header: 'User',
      render: (u) => (
        <span>
          <span className="title">{u.name}</span>
          {u.disabled ? <span className="pill breach" style={{ marginLeft: 8 }}>disabled</span> : null}
          <div className="text-muted small">{u.email}</div>
        </span>
      ),
    },
    { key: 'role', header: 'Role', render: (u) => <span className="pill info">{u.role.replaceAll('_', ' ')}</span> },
    { key: 'region', header: 'Region', render: (u) => u.region_name ?? <span className="text-muted">all</span> },
    {
      key: 'skills', header: 'Skills',
      render: (u) => (
        <span className="flex wrap" style={{ gap: 4 }}>
          {(u.skills ?? []).slice(0, 3).map((s) => <span className="pill neutral" key={s.name}>{s.name}·{s.level}</span>)}
          {(u.skills ?? []).length > 3 && <span className="mono-tag">+{(u.skills ?? []).length - 3}</span>}
          {(u.skills ?? []).length === 0 && <span className="text-muted">—</span>}
        </span>
      ),
    },
    { key: 'wos', header: 'Active WOs', num: true, render: (u) => u.active_work_orders ?? 0 },
    {
      key: 'actions', header: '',
      render: (u) => (
        can('users:write') && u.id !== session?.user.id ? (
          <span className="flex" style={{ gap: 6 }} onClick={(e) => e.stopPropagation()}>
            <button className="btn sm" onClick={() => setSkillUser(u)}>Skills</button>
            <button className="btn sm"
              onClick={() => run(() => api.patch(`/api/admin/users/${u.id}`, { disabled: !u.disabled }), u.disabled ? 'User enabled' : 'User disabled — sessions revoked')
                .then((ok) => ok && users.reload())}>
              {u.disabled ? 'Enable' : 'Disable'}
            </button>
            <button className="btn ghost sm" title="Revoke all sessions"
              onClick={() => run(() => api.delWith('/api/admin/sessions', { userId: u.id }), 'Sessions revoked')
                .then((ok) => ok && users.reload())}>
              ⏻
            </button>
          </span>
        ) : null
      ),
    },
  ];

  return (
    <Shell title="Org & users" crumb={overview.data?.org.name} actions={can('users:write') ? (
      <button className="btn primary sm" onClick={() => setShowNew(true)}>+ Invite user</button>
    ) : undefined}>
      {overview.data && (
        <div className="grid cols-4 mb-2">
          <div className="panel stat"><span className="label">Members</span><span className="value">{overview.data.counts.users}</span></div>
          <div className="panel stat"><span className="label">Assets</span><span className="value">{overview.data.counts.assets}</span>
            <span className="delta">{overview.data.counts.sites} sites · {overview.data.counts.regions} regions</span></div>
          <div className="panel stat"><span className="label">Open incidents</span><span className="value">{overview.data.counts.openIncidents}</span></div>
          <div className="panel stat"><span className="label">Active work orders</span><span className="value">{overview.data.counts.activeWorkOrders}</span>
            <span className="delta">{overview.data.counts.warehouses} warehouses · {overview.data.counts.products} products</span></div>
        </div>
      )}

      <div className="panel">
        <div className="panel-head">
          <h2>Members</h2><span className="spacer" />
          {can('users:write') && (
            <span className="flex">
              <input className="input" style={{ width: 180 }} placeholder="New skill name" aria-label="New skill"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const v = (e.target as HTMLInputElement).value.trim();
                    if (v) run(() => api.post('/api/admin/skills', { name: v }), 'Skill created').then((ok) => ok && skills.reload());
                    (e.target as HTMLInputElement).value = '';
                  }
                }} />
            </span>
          )}
        </div>
        {users.loading && !users.data ? <Loading label="Loading members" /> : null}
        {users.error ? <ErrorState error={users.error} retry={users.reload} /> : null}
        {users.data && (
          <DataTable rows={users.data} columns={columns}
            empty={<EmptyState title="No members" />} />
        )}
      </div>

      <div className="panel mt-3">
        <div className="panel-head">
          <h2>Job queue</h2><span className="spacer" />
          <span className="mono-tag">durable · retries · dead-letter</span>
        </div>
        <div className="panel-body">
          {jobs.data && (
            <div className="grid cols-4 mb-2" style={{ gap: 10 }}>
              {(['pending', 'running', 'succeeded', 'failed', 'dead'] as const).map((k) => (
                <div className="panel stat" key={k} style={{ padding: '10px 14px' }}>
                  <span className="label">{k}</span>
                  <span className="value" style={{ fontSize: 20 }}>{jobs.data!.stats[k] ?? 0}</span>
                </div>
              ))}
            </div>
          )}
          {jobs.data && jobs.data.dead.length > 0 && (
            <>
              <h3 className="mb-1">Dead letters</h3>
              <div className="table-wrap mb-2">
                <table className="data">
                  <thead><tr><th>Type</th><th className="num">Attempts</th><th>Last error</th><th>Updated</th></tr></thead>
                  <tbody>
                    {jobs.data.dead.slice(0, 10).map((d) => (
                      <tr key={d.id} style={{ cursor: 'default' }}>
                        <td className="mono">{d.type}</td>
                        <td className="num">{d.attempts}/{d.max_attempts}</td>
                        <td className="text-dim small">{d.last_error ?? '—'}</td>
                        <td className="mono">{d.updated_at ? timeAgo(d.updated_at) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <h3 className="mb-1">Recent jobs</h3>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Type</th><th>Status</th><th className="num">Attempts</th><th>Run at</th><th>Error</th></tr></thead>
              <tbody>
                {(jobs.data?.recent ?? []).slice(0, 12).map((j) => (
                  <tr key={j.id} style={{ cursor: 'default' }}>
                    <td className="mono">{j.type}</td>
                    <td><StatusPill status={j.status === 'succeeded' ? 'approved' : j.status === 'dead' || j.status === 'failed' ? 'rejected' : 'assigned'} />
                      <span className="mono-tag" style={{ marginLeft: 6 }}>{j.status}</span></td>
                    <td className="num">{j.attempts}/{j.max_attempts}</td>
                    <td className="mono">{fmtDateTime(j.run_at)}</td>
                    <td className="text-dim small">{j.last_error ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {showNew && <NewUserModal onClose={() => setShowNew(false)} onCreated={() => { setShowNew(false); users.reload(); void refreshSession(); }} />}
      {skillUser && <SkillsModal user={skillUser} onClose={() => setSkillUser(null)} onSaved={() => { setSkillUser(null); users.reload(); }} />}
    </Shell>
  );
}

function NewUserModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { run, busy } = useAction();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('engineer');
  const regions = useApiData<{ id: string; name: string }[]>(() => api.get('/api/regions'), []);
  const [regionId, setRegionId] = useState('');
  const valid = email.includes('@') && name.trim().length >= 2 && password.length >= 10 && /[a-zA-Z]/.test(password) && /[0-9]/.test(password);
  return (
    <Modal title="Invite user" onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !valid}
          onClick={() => run(() => api.post('/api/admin/users', {
            email: email.trim(), name: name.trim(), password, role,
            regionId: regionId || null,
          }), 'User invited').then((ok) => ok && onCreated())}>
          Create user
        </button>
      </>}>
      <Field label="Email"><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Password" hint="Minimum 10 characters with letters and digits. Never stored or logged in plaintext.">
        <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
      </Field>
      <div className="grid cols-2">
        <Field label="Role">
          <select className="select" value={role} onChange={(e) => setRole(e.target.value)}>
            {ROLES.map((r) => <option key={r} value={r}>{r.replaceAll('_', ' ')}</option>)}
          </select>
        </Field>
        <Field label="Home region" hint="Optional.">
          <select className="select" value={regionId} onChange={(e) => setRegionId(e.target.value)}>
            <option value="">All regions</option>
            {(regions.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </Field>
      </div>
    </Modal>
  );
}

function SkillsModal({ user, onClose, onSaved }: { user: AdminUser; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction();
  const skills = useApiData<{ id: string; name: string }[]>(() => api.get('/api/admin/skills'), []);
  const [levels, setLevels] = useState<Record<string, number>>(() => {
    const m: Record<string, number> = {};
    for (const s of user.skills ?? []) m[s.name] = s.level;
    return m;
  });
  return (
    <Modal title={`Skills — ${user.name}`} onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy}
          onClick={() => run(() => api.put(`/api/admin/users/${user.id}/skills`, {
            skills: Object.entries(levels).map(([name, level]) => ({ name, level })),
          }), 'Skills updated').then((ok) => ok && onSaved())}>
          Save skills
        </button>
      </>}>
      {(skills.data ?? []).length === 0 && <p className="text-muted small">No skills defined yet.</p>}
      {(skills.data ?? []).map((s) => (
        <div className="flex" key={s.id}>
          <span style={{ flex: 1 }}>{s.name}</span>
          <select className="select" style={{ width: 120 }} aria-label={`${s.name} level`}
            value={levels[s.name] ?? 0}
            onChange={(e) => {
              const v = Number(e.target.value);
              setLevels((prev) => {
                const next = { ...prev };
                if (v === 0) delete next[s.name]; else next[s.name] = v;
                return next;
              });
            }}>
            <option value={0}>—</option>
            {[1, 2, 3, 4, 5].map((l) => <option key={l} value={l}>Level {l}</option>)}
          </select>
        </div>
      ))}
      <p className="small text-muted">Skill levels feed the dispatch recommendation engine (up to +25 points per matched skill).</p>
    </Modal>
  );
}