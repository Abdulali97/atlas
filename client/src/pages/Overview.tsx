import { Link } from 'react-router-dom';
import { api } from '../api';
import { useApiData, useStore } from '../store';
import { HBars, StackBar, TrendChart, type TrendPoint } from '../charts';
import {
  EmptyState, ErrorState, Loading, SectionTitle, SeverityChip, Shell, StatusPill, fmtNum,
} from '../components';

interface OverviewData {
  open_incidents_by_severity: { severity: string; count: number }[];
  mta: { count: number; avgMinutes: number | null };
  mttr: { count: number; avgMinutes: number | null };
  sla: {
    total: number;
    ack_met: number; ack_breached: number; ack_pending: number;
    resolve_met: number; resolve_breached: number; resolve_pending: number;
    ack_compliance_pct: number | null; resolve_compliance_pct: number | null;
  };
  work_order_backlog: { by_status: { status: string; count: number }[]; overdue: number; active_avg_age_days: number | null };
  engineer_utilization: { user_id: string; name: string; active: number; completed_in_range: number; avg_hours_to_complete: number | null }[];
  inventory_consumption: { by_product: { sku: string; product_name?: string; consumed_qty: number }[]; movements: number };
  asset_availability: {
    total_active: number; operational: number; availability_pct: number | null;
    by_status: { status: string; count: number }[];
    by_region: { region: string; operational: number; total: number }[];
  };
  incident_trend: TrendPoint[];
}

function mins(v: number | null): string {
  if (v === null) return '—';
  if (v < 60) return `${Math.round(v)}m`;
  return `${(v / 60).toFixed(1)}h`;
}

export function OverviewPage() {
  const { session } = useStore();
  const { data, error, loading } = useApiData<OverviewData>(() => api.get('/api/analytics/overview'), []);

  if (loading && !data) return <Shell title="Overview"><Loading label="Loading operations overview" /></Shell>;
  if (error) return <Shell title="Overview"><ErrorState error={error} /></Shell>;
  if (!data) return null;

  const openTotal = data.open_incidents_by_severity.reduce((s, x) => s + x.count, 0);
  const csv = (metric: string) => `/api/analytics/export.csv?metric=${metric}`;

  return (
    <Shell title="Operations overview" crumb={`last 30 days · ${session?.org.name ?? ''}`}>
      <div className="grid cols-4 mb-2">
        <Link to="/incidents?open=true" className="panel stat" style={{ color: 'inherit' }}>
          <span className="label">Open incidents</span>
          <span className="value">{openTotal}</span>
          <span className="delta flex" style={{ gap: 6, marginTop: 4 }}>
            {data.open_incidents_by_severity.map((s) => (
              <span key={s.severity} className="flex" style={{ gap: 3 }}>
                <SeverityChip severity={s.severity} /> {s.count}
              </span>
            ))}
          </span>
        </Link>
        <div className="panel stat">
          <span className="label">Mean time to acknowledge</span>
          <span className="value">{mins(data.mta.avgMinutes)}</span>
          <span className="delta">over {data.mta.count} acked incidents</span>
        </div>
        <div className="panel stat">
          <span className="label">Mean time to resolve</span>
          <span className="value">{mins(data.mttr.avgMinutes)}</span>
          <span className="delta">over {data.mttr.count} resolved incidents</span>
        </div>
        <div className={`panel stat ${data.sla.ack_compliance_pct !== null && data.sla.ack_compliance_pct < 80 ? 'breach' : 'ok'}`}>
          <span className="label">Ack SLA compliance</span>
          <span className="value">{data.sla.ack_compliance_pct === null ? '—' : `${data.sla.ack_compliance_pct}%`}</span>
          <span className="delta">resolve: {data.sla.resolve_compliance_pct === null ? '—' : `${data.sla.resolve_compliance_pct}%`} · {data.sla.total} tracked</span>
        </div>
      </div>

      <div className="grid mb-2" style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(280px, 1fr)' }}>
        <div className="panel">
          <div className="panel-head">
            <h2>Incident trend</h2><span className="spacer" />
            <a className="btn ghost sm" href={csv('trend')} download>CSV</a>
          </div>
          <div className="panel-body">
            <TrendChart data={data.incident_trend} />
          </div>
        </div>
        <div className="panel">
          <div className="panel-head">
            <h2>SLA compliance</h2><span className="spacer" />
            <a className="btn ghost sm" href={csv('sla')} download>CSV</a>
          </div>
          <div className="panel-body flex col" style={{ gap: 18 }}>
            <div>
              <h3 className="mb-1">Acknowledgement</h3>
              <StackBar caption="Ack SLA" segments={[
                { label: 'met', value: data.sla.ack_met, tone: 'ok' },
                { label: 'breached', value: data.sla.ack_breached, tone: 'breach' },
                { label: 'pending', value: data.sla.ack_pending, tone: 'neutral' },
              ]} />
            </div>
            <div>
              <h3 className="mb-1">Resolution</h3>
              <StackBar caption="Resolve SLA" segments={[
                { label: 'met', value: data.sla.resolve_met, tone: 'ok' },
                { label: 'breached', value: data.sla.resolve_breached, tone: 'breach' },
                { label: 'pending / paused', value: data.sla.resolve_pending, tone: 'neutral' },
              ]} />
            </div>
            <Link className="btn sm" to="/sla">Open SLA monitor</Link>
          </div>
        </div>
      </div>

      <div className="grid cols-3 mb-2">
        <div className="panel">
          <div className="panel-head">
            <h2>Work order backlog</h2><span className="spacer" />
            <a className="btn ghost sm" href={csv('backlog')} download>CSV</a>
          </div>
          <div className="panel-body">
            <HBars items={data.work_order_backlog.by_status.map((s) => ({
              label: s.status.replaceAll('_', ' '),
              value: s.count,
              color: s.status === 'in_progress' ? 'var(--warn)' : s.status === 'approved' ? 'var(--ok)' : undefined,
            }))} />
            <div className="flex mt-2 small text-dim" style={{ gap: 14 }}>
              <span>overdue: <strong className="mono" style={{ color: data.work_order_backlog.overdue > 0 ? 'var(--breach)' : undefined }}>{data.work_order_backlog.overdue}</strong></span>
              <span>avg active age: <strong className="mono">{data.work_order_backlog.active_avg_age_days ?? '—'}d</strong></span>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2>Asset availability</h2><span className="spacer" />
            <a className="btn ghost sm" href={csv('assets')} download>CSV</a>
          </div>
          <div className="panel-body">
            <div className="flex" style={{ alignItems: 'baseline', gap: 8 }}>
              <span className="mono" style={{ fontSize: 26, fontWeight: 700 }}>{data.asset_availability.availability_pct ?? '—'}%</span>
              <span className="text-muted small">operational · {data.asset_availability.operational}/{data.asset_availability.total_active} active assets</span>
            </div>
            <div className="mt-2">
              <HBars items={data.asset_availability.by_region.map((r) => ({
                label: r.region,
                value: r.total === 0 ? 0 : Math.round((r.operational / r.total) * 100),
                color: 'var(--info)',
              }))} unit="%" />
            </div>
            <p className="small text-muted mt-1">Share of each region's assets that are operational.</p>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2>Engineer utilization</h2><span className="spacer" />
            <a className="btn ghost sm" href={csv('engineers')} download>CSV</a>
          </div>
          <div className="panel-body">
            {data.engineer_utilization.length === 0
              ? <EmptyState title="No engineers" />
              : (
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Engineer</th><th className="num">Active</th><th className="num">Done</th><th className="num">Avg hrs</th></tr></thead>
                    <tbody>
                      {data.engineer_utilization.map((e) => (
                        <tr key={e.user_id} style={{ cursor: 'default' }}>
                          <td className="title">{e.name}</td>
                          <td className="num">{e.active}</td>
                          <td className="num">{e.completed_in_range}</td>
                          <td className="num">{e.avg_hours_to_complete ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            <p className="small text-muted mt-1">“Done” counts completed-and-approved work orders in range.</p>
          </div>
        </div>
      </div>

      <div className="grid cols-2">
        <div className="panel">
          <div className="panel-head">
            <h2>Top parts consumed</h2><span className="spacer" />
            <a className="btn ghost sm" href={csv('inventory')} download>CSV</a>
          </div>
          <div className="panel-body">
            {data.inventory_consumption.by_product.length === 0
              ? <EmptyState title="No consumption in range" hint={`Reservation consumption appears here as work orders complete (${fmtNum(data.inventory_consumption.movements)} movements recorded).`} />
              : <HBars items={data.inventory_consumption.by_product.slice(0, 8).map((p) => ({
                label: `${p.sku} · ${p.product_name ?? ''}`,
                value: p.consumed_qty,
              }))} />}
          </div>
        </div>
        <div className="panel">
          <div className="panel-head"><h2>Fleet status</h2></div>
          <div className="panel-body">
            <HBars items={data.asset_availability.by_status.map((s) => ({
              label: s.status,
              value: s.count,
              color: s.status === 'operational' ? 'var(--ok)' : s.status === 'degraded' ? 'var(--warn)' : s.status === 'down' ? 'var(--breach)' : 'var(--info)',
            }))} />
            <div className="flex wrap mt-2" style={{ gap: 8 }}>
              {data.asset_availability.by_status.map((s) => <StatusPill key={s.status} status={s.status} />)}
            </div>
          </div>
        </div>
      </div>

      <p className="small text-muted mt-3">
        <SectionTitle right={<Link className="btn ghost sm" to="/audit">Audit log →</Link>}>
          Every metric on this page is derivable from the immutable audit log and movement ledger.
        </SectionTitle>
      </p>
    </Shell>
  );
}