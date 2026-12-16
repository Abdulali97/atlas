import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type Page } from '../api';
import { useApiData } from '../store';
import {
  DataTable, EmptyState, ErrorState, Loading, Pagination, Shell, fmtDateTime, timeAgo, type Column,
} from '../components';

interface MovementRow {
  id: string;
  kind: string;
  product_id: string; sku: string; product_name: string;
  warehouse_id: string; warehouse_name: string;
  on_hand_delta: number; reserved_delta: number;
  transfer_id?: string | null; work_order_id?: string | null;
  reason?: string | null; actor_name?: string | null;
  idempotency_key?: string | null;
  created_at: number;
}

const KIND_TONE: Record<string, string> = {
  receipt: 'ok', issue: 'warn', transfer_in: 'info', transfer_out: 'info',
  adjustment: 'neutral', reserve: 'warn', reserve_release: 'neutral', reserve_consume: 'breach',
};

const PAGE_SIZE = 30;

export function MovementsPage() {
  const [params, setParams] = useSearchParams();
  const kind = params.get('kind') ?? '';
  const transferId = params.get('transferId') ?? '';
  const [page, setPage] = useState(1);

  const query = useMemo(() => {
    const q: Record<string, string | number> = { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE };
    if (kind) q.kind = kind;
    if (transferId) q.transferId = transferId;
    return q;
  }, [kind, transferId, page]);

  const { data, error, loading } = useApiData<Page<MovementRow>>(
    () => api.get('/api/stock/movements', query), [JSON.stringify(query)]);

  const columns: Column<MovementRow>[] = [
    { key: 'when', header: 'When', render: (r) => <span className="nowrap" title={fmtDateTime(r.created_at)}>{timeAgo(r.created_at)}</span> },
    { key: 'kind', header: 'Kind', render: (r) => <span className={`pill ${KIND_TONE[r.kind] ?? 'neutral'}`}>{r.kind.replaceAll('_', ' ')}</span> },
    { key: 'sku', header: 'SKU', render: (r) => <span className="mono">{r.sku}</span> },
    { key: 'product', header: 'Product', render: (r) => r.product_name },
    { key: 'warehouse', header: 'Warehouse', render: (r) => r.warehouse_name },
    {
      key: 'onhand', header: 'On hand Δ', num: true,
      render: (r) => (
        <span style={{ color: r.on_hand_delta > 0 ? 'var(--ok)' : r.on_hand_delta < 0 ? 'var(--breach)' : undefined }}>
          {r.on_hand_delta > 0 ? `+${r.on_hand_delta}` : r.on_hand_delta}
        </span>
      ),
    },
    {
      key: 'reserved', header: 'Reserved Δ', num: true,
      render: (r) => (r.reserved_delta === 0 ? '—' : <span>{r.reserved_delta > 0 ? `+${r.reserved_delta}` : r.reserved_delta}</span>),
    },
    { key: 'reason', header: 'Reason', render: (r) => r.reason ?? <span className="text-muted">—</span> },
    { key: 'actor', header: 'Actor', render: (r) => r.actor_name ?? <span className="text-muted">system</span> },
    {
      key: 'links', header: 'Links',
      render: (r) => (
        <span className="flex" style={{ gap: 6 }}>
          {r.transfer_id && (
            <button className="btn ghost sm mono" title="Show both legs of this transfer"
              onClick={(e) => { e.stopPropagation(); setParams({ transferId: r.transfer_id! }); }}>
              ⇄ transfer
            </button>
          )}
          {r.work_order_id && <Link to={`/workorders/${r.work_order_id}`} className="mono" onClick={(e) => e.stopPropagation()}>WO</Link>}
        </span>
      ),
    },
  ];

  return (
    <Shell title="Movement ledger" crumb="immutable history of every stock change">
      <div className="toolbar">
        <select className="select" value={kind} aria-label="Movement kind filter"
          onChange={(e) => {
            const next = new URLSearchParams(params);
            if (e.target.value) next.set('kind', e.target.value); else next.delete('kind');
            setParams(next); setPage(1);
          }}>
          <option value="">All kinds</option>
          {['receipt', 'issue', 'transfer_in', 'transfer_out', 'adjustment', 'reserve', 'reserve_release', 'reserve_consume']
            .map((k) => <option key={k} value={k}>{k.replaceAll('_', ' ')}</option>)}
        </select>
        {transferId && (
          <span className="flex">
            <span className="pill info">transfer {transferId.slice(0, 10)}…</span>
            <button className="btn ghost sm" onClick={() => { const next = new URLSearchParams(params); next.delete('transferId'); setParams(next); }}>clear</button>
          </span>
        )}
        <span className="spacer" />
        <Link className="btn sm" to="/inventory">← Stock levels</Link>
      </div>

      <div className="panel">
        {loading && !data ? <Loading label="Loading ledger" /> : null}
        {error ? <ErrorState error={error} /> : null}
        {data && (
          <>
            <DataTable rows={data.rows} columns={columns}
              empty={<EmptyState title="No movements match" hint="Adjust the filters — the ledger itself is append-only." />} />
            <div style={{ padding: '0 12px 10px' }}>
              <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} onPage={setPage} />
            </div>
          </>
        )}
        <div className="panel-body" style={{ paddingTop: 0 }}>
          <p className="small text-muted">
            Rows are never updated or deleted: receipts, issues, transfers (paired by transfer id),
            adjustments, and reservation lifecycle events all append here with actor, reason and idempotency key.
          </p>
        </div>
      </div>
    </Shell>
  );
}