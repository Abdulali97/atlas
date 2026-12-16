import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type Page } from '../api';
import { useApiData, useStore } from '../store';
import {
  EmptyState, ErrorState, Field, Loading, Modal, Shell, SeverityChip,
  StatusPill, fmtDate, fmtDateTime, timeAgo, useAction,
} from '../components';

interface AssetRow {
  id: string; name: string; category: string; status: string; criticality: string;
  serial?: string | null; site_id: string; building_id?: string | null;
  site_name?: string; region_name?: string; building_name?: string;
  owner_name?: string | null; health?: string; open_incidents?: number;
  firmware?: string | null; notes?: string | null; last_maintenance_at?: number | null;
}

interface AssetDetail extends AssetRow {
  region_id?: string;
  dependencies: { id: string; depends_on_asset_id: string; depends_on_name: string; depends_on_category?: string; dependency_type: string }[];
  dependents: { id: string; asset_id: string; dependent_name: string; dependent_category?: string; dependency_type: string }[];
  maintenance: { id: string; kind: string; performed_at: number; notes?: string | null; cost_cents?: number | null; performed_by_name?: string | null }[];
  incidents: { id: string; number: string; title: string; severity: string; status: string; created_at: number }[];
}

const HEALTH_TONE: Record<string, string> = { healthy: 'ok', degraded: 'warn', critical: 'breach', unknown: 'neutral' };
const DEP_TYPES = ['powers', 'cools', 'connects_to', 'monitors', 'mounts', 'feeds'];

export function AssetsPage() {
  const { id: routeAssetId } = useParams();
  const [selected, setSelected] = useState<string | null>(routeAssetId ?? null);
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const regions = useApiData<{ id: string; name: string }[]>(() => api.get('/api/regions'), []);
  const sites = useApiData<{ id: string; name: string; region_id: string }[]>(() => api.get('/api/sites'), []);
  const buildings = useApiData<{ id: string; name: string; site_id: string }[]>(() => api.get('/api/buildings'), []);
  const assets = useApiData<Page<AssetRow>>(
    () => api.get('/api/assets', { limit: 200, ...(search ? { search } : {}) }), [search]);

  const tree = useMemo(() => {
    const sitesByRegion = new Map<string, { id: string; name: string; region_id: string }[]>();
    for (const s of sites.data ?? []) {
      const list = sitesByRegion.get(s.region_id) ?? [];
      list.push(s);
      sitesByRegion.set(s.region_id, list);
    }
    return (regions.data ?? []).map((r) => ({
      region: r,
      sites: (sitesByRegion.get(r.id) ?? []).map((s) => ({
        site: s,
        buildings: (buildings.data ?? []).filter((b) => b.site_id === s.id),
        assets: (assets.data?.rows ?? []).filter((a) => a.site_id === s.id && !a.building_id),
      })),
    }));
  }, [regions.data, sites.data, buildings.data, assets.data]);

  const toggle = (key: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const treeLoading = regions.loading || sites.loading || assets.loading;

  return (
    <Shell title="Asset explorer" crumb="regions → sites → buildings → equipment">
      <div className="grid" style={{ gridTemplateColumns: 'minmax(260px, 1fr) minmax(0, 2fr)' }}>
        <div className="panel" style={{ alignSelf: 'start' }}>
          <div className="panel-body" style={{ padding: 10 }}>
            <input className="input" placeholder="Filter assets…" aria-label="Filter assets"
              value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {treeLoading && !assets.data ? <Loading label="Building hierarchy" /> : null}
          <div className="panel-body" style={{ paddingTop: 0, maxHeight: '72vh', overflowY: 'auto' }}>
            {tree.map(({ region, sites: rs }) => (
              <div key={region.id}>
                <button className="tree-row" style={{ width: '100%', background: 'none', border: 'none', font: 'inherit', color: 'inherit', cursor: 'pointer' }}
                  onClick={() => toggle(region.id)} aria-expanded={!collapsed.has(region.id)}>
                  <span className="tree-toggle">{collapsed.has(region.id) ? '▸' : '▾'}</span>
                  <strong>{region.name}</strong>
                </button>
                {!collapsed.has(region.id) && (
                  <ul>
                    {rs.map(({ site, buildings: bs, assets: sa }) => (
                      <li key={site.id}>
                        <button className="tree-row" style={{ width: '100%', background: 'none', border: 'none', font: 'inherit', color: 'inherit', cursor: 'pointer' }}
                          onClick={() => toggle(site.id)} aria-expanded={!collapsed.has(site.id)}>
                          <span className="tree-toggle">{collapsed.has(site.id) ? '▸' : '▾'}</span>
                          {site.name}
                          <span className="spacer" />
                          <span className="mono-tag">
                            {sa.length + bs.reduce((n, b) => n + (assets.data?.rows ?? []).filter((a) => a.building_id === b.id).length, 0)}
                          </span>
                        </button>
                        {!collapsed.has(site.id) && (
                          <ul>
                            {bs.map((b) => {
                              const bas = (assets.data?.rows ?? []).filter((a) => a.building_id === b.id);
                              return (
                                <li key={b.id}>
                                  <button className="tree-row" style={{ width: '100%', background: 'none', border: 'none', font: 'inherit', color: 'inherit', cursor: 'pointer' }}
                                    onClick={() => toggle(b.id)} aria-expanded={!collapsed.has(b.id)}>
                                    <span className="tree-toggle">{collapsed.has(b.id) ? '▸' : '▾'}</span>
                                    {b.name}
                                  </button>
                                  {!collapsed.has(b.id) && (
                                    <ul>
                                      {bas.map((a) => <AssetTreeRow key={a.id} asset={a} selected={selected === a.id} onSelect={setSelected} />)}
                                    </ul>
                                  )}
                                </li>
                              );
                            })}
                            {sa.map((a) => <AssetTreeRow key={a.id} asset={a} selected={selected === a.id} onSelect={setSelected} />)}
                          </ul>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
            {tree.length === 0 && !treeLoading && <EmptyState title="No regions yet" />}
          </div>
        </div>

        <div>
          {selected
            ? <AssetDetailPanel key={selected} assetId={selected} onSelect={setSelected} />
            : <div className="panel"><EmptyState title="Select an asset" hint="Pick equipment from the hierarchy to see health, dependencies and maintenance history." /></div>}
        </div>
      </div>
    </Shell>
  );
}

function AssetTreeRow({ asset, selected, onSelect }: { asset: AssetRow; selected: boolean; onSelect: (id: string) => void }) {
  const tone = HEALTH_TONE[asset.health ?? 'unknown'] ?? 'neutral';
  return (
    <li>
      <button className={`tree-row ${selected ? 'selected' : ''}`} style={{ width: '100%', background: selected ? undefined : 'none', border: 'none', font: 'inherit', color: 'inherit', cursor: 'pointer' }}
        onClick={() => onSelect(asset.id)}>
        <span className={`pill ${tone}`} style={{ padding: '0 6px' }}>{asset.health ?? asset.status}</span>
        <span className="spacer" style={{ flex: 1, textAlign: 'left' }}>{asset.name}</span>
        {asset.open_incidents ? <span className="pill breach">{asset.open_incidents}</span> : null}
      </button>
    </li>
  );
}

function AssetDetailPanel({ assetId, onSelect }: { assetId: string; onSelect: (id: string) => void }) {
  const { can } = useStore();
  const { data, error, loading, reload } = useApiData<AssetDetail>(() => api.get(`/api/assets/${assetId}`), [assetId]);
  const { run, busy } = useAction();
  const [showDep, setShowDep] = useState(false);
  const [showMx, setShowMx] = useState(false);

  if (loading && !data) return <div className="panel"><Loading label="Loading asset" /></div>;
  if (error) return <div className="panel"><ErrorState error={error} retry={reload} /></div>;
  if (!data) return null;
  const a = data;
  const tone = HEALTH_TONE[a.health ?? 'unknown'] ?? 'neutral';

  return (
    <div className="flex col" style={{ gap: 14 }}>
      <div className="panel">
        <div className="panel-body">
          <div className="flex wrap">
            <div style={{ flex: 1, minWidth: 220 }}>
              <h2>{a.name}</h2>
              <div className="text-muted small mt-1">
                {a.category} · {a.region_name} → {a.site_name}{a.building_name ? ` → ${a.building_name}` : ''}
                {a.serial ? <> · serial <span className="mono-tag">{a.serial}</span></> : null}
              </div>
            </div>
            <span className={`pill ${tone}`}>{a.health ?? a.status}</span>
            <StatusPill status={a.status} />
            <span className="pill neutral">{a.criticality}</span>
          </div>
          {can('assets:write') && (
            <div className="flex wrap mt-2">
              <button className="btn sm" onClick={() => setShowDep(true)}>+ Dependency</button>
              <button className="btn sm" onClick={() => setShowMx(true)}>Record maintenance</button>
            </div>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-head"><h2>Dependency graph</h2><span className="spacer" /><span className="mono-tag">depth 1</span></div>
        <div className="panel-body">
          <DependencyGraph asset={a} onSelect={onSelect} />
          {(a.dependencies.length > 0 || a.dependents.length > 0) ? (
            <div className="table-wrap mt-2">
              <table className="data">
                <thead><tr><th>Relation</th><th>Asset</th><th>Type</th><th /></tr></thead>
                <tbody>
                  {a.dependencies.map((d) => (
                    <tr key={d.id}>
                      <td className="text-dim">depends on</td>
                      <td><button className="btn ghost sm" onClick={() => onSelect(d.depends_on_asset_id)}>{d.depends_on_name}</button></td>
                      <td><span className="pill info">{d.dependency_type}</span></td>
                      <td className="right">
                        {can('assets:write') && (
                          <button className="btn ghost sm" disabled={busy} aria-label={`Remove dependency on ${d.depends_on_name}`}
                            onClick={() => run(() => api.delWith(`/api/assets/${a.id}/dependencies`, { dependsOnAssetId: d.depends_on_asset_id, dependencyType: d.dependency_type }), 'Dependency removed').then((ok) => ok && reload())}>
                            Remove
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {a.dependents.map((d) => (
                    <tr key={d.id}>
                      <td className="text-dim">depended on by</td>
                      <td><button className="btn ghost sm" onClick={() => onSelect(d.asset_id)}>{d.dependent_name}</button></td>
                      <td><span className="pill info">{d.dependency_type}</span></td>
                      <td />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="text-muted small">No dependencies recorded. The server rejects any edge that would create a cycle.</p>}
        </div>
      </div>

      <div className="grid cols-2">
        <div className="panel">
          <div className="panel-head"><h2>Incidents</h2></div>
          <div className="panel-body">
            {a.incidents.length === 0 ? <p className="text-muted small">None on record.</p> : (
              <ul className="small" style={{ margin: 0, paddingLeft: 0, listStyle: 'none' }}>
                {a.incidents.map((i) => (
                  <li key={i.id} className="flex mb-1">
                    <SeverityChip severity={i.severity} />
                    <Link to={`/incidents/${i.id}`}>{i.number}</Link>
                    <span className="text-dim" style={{ flex: 1 }}>{i.title}</span>
                    <span className="text-muted nowrap">{timeAgo(i.created_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <div className="panel">
          <div className="panel-head"><h2>Maintenance</h2></div>
          <div className="panel-body">
            {a.maintenance.length === 0 ? <p className="text-muted small">No maintenance records.</p> : (
              <ul className="timeline">
                {a.maintenance.slice(0, 8).map((m) => (
                  <li key={m.id}>
                    <div className="t-head">
                      <strong>{m.kind}</strong>
                      <span className="t-when">{fmtDate(m.performed_at)}</span>
                    </div>
                    <div className="t-body">
                      {m.notes ?? ''}
                      {m.cost_cents != null ? <span className="mono-tag"> · ${(m.cost_cents / 100).toFixed(2)}</span> : null}
                      {m.performed_by_name ? <span className="text-muted"> · {m.performed_by_name}</span> : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      {showDep && (
        <AddDependencyModal asset={a} onClose={() => setShowDep(false)}
          onAdded={() => { setShowDep(false); reload(); }} />
      )}
      {showMx && (
        <MaintenanceModal assetId={a.id} onClose={() => setShowMx(false)}
          onSaved={() => { setShowMx(false); reload(); }} />
      )}
    </div>
  );
}

function DependencyGraph({ asset, onSelect }: { asset: AssetDetail; onSelect: (id: string) => void }) {
  const ups = asset.dependencies;
  const downs = asset.dependents;
  const maxRows = Math.max(ups.length, downs.length, 1);
  const rowH = 46;
  const height = Math.max(maxRows * rowH + 30, 120);
  const midY = height / 2;
  const upY = (i: number) => midY - ((maxRows - 1) / 2 - i) * rowH;
  const downY = (i: number) => midY - ((maxRows - 1) / 2 - i) * rowH;

  return (
    <svg viewBox={`0 0 640 ${height}`} width="100%" height={height} role="img"
      aria-label={`Dependency graph for ${asset.name}: ${downs.length} dependents, ${ups.length} dependencies`}>
      {ups.map((d, i) => (
        <g key={d.id}>
          <line x1={320} y1={midY} x2={500} y2={upY(i)} stroke="var(--border-strong)" strokeWidth={1.5} markerEnd="url(#arrow)" />
          <text x={410} y={upY(i) - 6} textAnchor="middle" className="mono-tag" fill="var(--muted)" fontSize={10}>{d.dependency_type}</text>
          <g onClick={() => onSelect(d.depends_on_asset_id)} style={{ cursor: 'pointer' }}>
            <rect x={500} y={upY(i) - 14} width={132} height={28} rx={6} fill="var(--panel-2)" stroke="var(--border-strong)" />
            <text x={566} y={upY(i) + 4} textAnchor="middle" fill="var(--text)" fontSize={11}>{d.depends_on_name.slice(0, 18)}</text>
          </g>
        </g>
      ))}
      {downs.map((d, i) => (
        <g key={d.id}>
          <line x1={140} y1={downY(i)} x2={320} y2={midY} stroke="var(--border-strong)" strokeWidth={1.5} markerEnd="url(#arrow)" />
          <text x={230} y={downY(i) - 6} textAnchor="middle" fill="var(--muted)" fontSize={10}>{d.dependency_type}</text>
          <g onClick={() => onSelect(d.asset_id)} style={{ cursor: 'pointer' }}>
            <rect x={8} y={downY(i) - 14} width={132} height={28} rx={6} fill="var(--panel-2)" stroke="var(--border-strong)" />
            <text x={74} y={downY(i) + 4} textAnchor="middle" fill="var(--text)" fontSize={11}>{d.dependent_name.slice(0, 18)}</text>
          </g>
        </g>
      ))}
      <rect x={250} y={midY - 18} width={140} height={36} rx={8} fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth={1.5} />
      <text x={320} y={midY - 2} textAnchor="middle" fill="var(--text)" fontSize={12} fontWeight={700}>{asset.name.slice(0, 20)}</text>
      <text x={320} y={midY + 12} textAnchor="middle" fill="var(--muted)" fontSize={10}>{asset.category}</text>
      <defs>
        <marker id="arrow" viewBox="0 0 8 8" refX={7} refY={4} markerWidth={6} markerHeight={6} orient="auto">
          <path d="M0,0 L8,4 L0,8 Z" fill="var(--border-strong)" />
        </marker>
      </defs>
      {ups.length === 0 && downs.length === 0 && (
        <text x={320} y={height - 8} textAnchor="middle" fill="var(--muted)" fontSize={11}>no dependencies</text>
      )}
    </svg>
  );
}

function AddDependencyModal({ asset, onClose, onAdded }: { asset: AssetDetail; onClose: () => void; onAdded: () => void }) {
  const { run, busy } = useAction();
  const [targetId, setTargetId] = useState('');
  const [type, setType] = useState('powers');
  const candidates = useApiData<Page<AssetRow>>(() => api.get('/api/assets', { limit: 200 }), []);
  return (
    <Modal title={`Dependency for ${asset.name}`} onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !targetId}
          onClick={() => run(() => api.post(`/api/assets/${asset.id}/dependencies`, { dependsOnAssetId: targetId, dependencyType: type }), 'Dependency added').then((ok) => ok && onAdded())}>
          Add dependency
        </button>
      </>}>
      <Field label="This asset depends on" hint="Cycles are rejected by the server.">
        <select className="select" value={targetId} onChange={(e) => setTargetId(e.target.value)}>
          <option value="">Choose an asset…</option>
          {(candidates.data?.rows ?? []).filter((a) => a.id !== asset.id).map((a) => (
            <option key={a.id} value={a.id}>{a.name} ({a.site_name})</option>
          ))}
        </select>
      </Field>
      <Field label="Dependency type">
        <select className="select" value={type} onChange={(e) => setType(e.target.value)}>
          {DEP_TYPES.map((t) => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}
        </select>
      </Field>
    </Modal>
  );
}

function MaintenanceModal({ assetId, onClose, onSaved }: { assetId: string; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction();
  const [kind, setKind] = useState('preventive');
  const [notes, setNotes] = useState('');
  const [cost, setCost] = useState('');
  return (
    <Modal title="Record maintenance" onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy}
          onClick={() => run(() => api.post(`/api/assets/${assetId}/maintenance`, {
            kind,
            notes: notes.trim() || undefined,
            costCents: cost ? Math.round(Number(cost) * 100) : undefined,
          }), 'Maintenance recorded').then((ok) => ok && onSaved())}>
          Save record
        </button>
      </>}>
      <Field label="Kind">
        <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="preventive">Preventive</option><option value="corrective">Corrective</option>
          <option value="inspection">Inspection</option><option value="upgrade">Upgrade</option>
        </select>
      </Field>
      <Field label="Notes">
        <textarea className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <Field label="Cost (USD)" hint="Optional.">
        <input className="input" type="number" min="0" step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} />
      </Field>
      <p className="small text-muted">Performed at {fmtDateTime(Date.now())} unless the server clock says otherwise.</p>
    </Modal>
  );
}