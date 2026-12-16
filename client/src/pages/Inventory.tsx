import { useMemo, useState } from 'react';
import { api, newIdempotencyKey, type Page } from '../api';
import { useApiData, useStore } from '../store';
import {
  DataTable, EmptyState, ErrorState, Field, Loading, Modal, Pagination,
  Shell, timeAgo, useAction, type Column,
} from '../components';

interface StockRow {
  id?: string;
  product_id: string; sku: string; product_name: string; unit?: string;
  warehouse_id: string; warehouse_name: string; warehouse_code?: string;
  on_hand: number; reserved: number; available: number; reorder_point?: number;
}

interface LowStock { product_id: string; sku: string; product_name: string; warehouse_id: string; warehouse_name?: string; on_hand: number; reserved: number; reorder_point: number }

export function InventoryPage() {
  const { can } = useStore();
  const [warehouseId, setWarehouseId] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [modal, setModal] = useState<'receipt' | 'adjust' | 'transfer' | null>(null);
  const pageSize = 25;

  const warehouses = useApiData<{ id: string; name: string; code?: string }[]>(() => api.get('/api/warehouses'), []);
  const alerts = useApiData<{ low_stock: LowStock[]; alerts: { id: string; message: string; created_at: number }[] }>(
    () => api.get('/api/inventory/alerts'), []);

  const query = useMemo(() => {
    const q: Record<string, string | number> = { limit: pageSize, offset: (page - 1) * pageSize };
    if (warehouseId) q.warehouseId = warehouseId;
    if (lowOnly) q.lowStock = 'true';
    if (search) q.search = search;
    return q;
  }, [warehouseId, lowOnly, search, page]);

  const stock = useApiData<Page<StockRow>>(() => api.get('/api/stock', query), [JSON.stringify(query)]);
  const { run: runScan, busy: scanBusy } = useAction();

  const columns: Column<StockRow>[] = [
    { key: 'sku', header: 'SKU', render: (r) => <span className="mono">{r.sku}</span> },
    { key: 'product', header: 'Product', render: (r) => <span className="title">{r.product_name}</span> },
    { key: 'warehouse', header: 'Warehouse', render: (r) => r.warehouse_name },
    { key: 'onhand', header: 'On hand', num: true, render: (r) => r.on_hand },
    { key: 'reserved', header: 'Reserved', num: true, render: (r) => r.reserved },
    { key: 'avail', header: 'Available', num: true, render: (r) => <strong>{r.available}</strong> },
    { key: 'reorder', header: 'Reorder pt', num: true, render: (r) => r.reorder_point ?? '—' },
    {
      key: 'state', header: 'State',
      render: (r) => {
        const low = (r.reorder_point ?? 0) > 0 && r.available <= (r.reorder_point ?? 0);
        return low ? <span className="pill warn">below reorder point</span> : <span className="pill ok">healthy</span>;
      },
    },
  ];

  return (
    <Shell title="Inventory" actions={can('inventory:write') ? (
      <span className="flex">
        <button className="btn sm" disabled={scanBusy}
          onClick={() => runScan(() => api.post('/api/inventory/scan'), 'Low-stock scan complete').then((ok) => ok && alerts.reload())}>
          {scanBusy ? 'Scanning…' : 'Run low-stock scan'}
        </button>
        <button className="btn primary sm" onClick={() => setModal('receipt')}>+ Receipt</button>
      </span>
    ) : undefined}>
      {(alerts.data?.alerts.length ?? 0) > 0 && (
        <div className="panel mb-2" style={{ borderColor: 'var(--warn)' }}>
          <div className="panel-body" style={{ padding: '10px 16px' }}>
            <h3 style={{ color: 'var(--warn)' }}>{alerts.data?.alerts.length} open inventory alert{(alerts.data?.alerts.length ?? 0) === 1 ? '' : 's'}</h3>
            <ul className="small" style={{ margin: '6px 0 0', paddingLeft: 16 }}>
              {alerts.data?.alerts.slice(0, 5).map((a) => <li key={a.id}>{a.message} <span className="mono-tag">({timeAgo(a.created_at)})</span></li>)}
            </ul>
          </div>
        </div>
      )}

      <div className="toolbar">
        <select className="select" value={warehouseId} aria-label="Warehouse filter"
          onChange={(e) => { setWarehouseId(e.target.value); setPage(1); }}>
          <option value="">All warehouses</option>
          {(warehouses.data ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
        <label className="flex small text-dim nowrap">
          <input type="checkbox" checked={lowOnly} onChange={(e) => { setLowOnly(e.target.checked); setPage(1); }} />
          Low stock only
        </label>
        <input className="input grow" placeholder="Search SKU or product…" aria-label="Search inventory"
          value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        {can('inventory:transfer') && <button className="btn" onClick={() => setModal('transfer')}>Transfer stock</button>}
        {can('inventory:write') && <button className="btn" onClick={() => setModal('adjust')}>Adjust count</button>}
      </div>

      <div className="panel">
        {stock.loading && !stock.data ? <Loading label="Loading stock" /> : null}
        {stock.error ? <ErrorState error={stock.error} retry={stock.reload} /> : null}
        {stock.data && (
          <>
            <DataTable rows={stock.data.rows} columns={columns}
              empty={<EmptyState title="No stock rows match" hint="Receive stock or clear the filters." />} />
            <div style={{ padding: '0 12px 10px' }}>
              <Pagination page={page} pageSize={pageSize} total={stock.data.total} onPage={setPage} />
            </div>
          </>
        )}
      </div>

      {modal === 'receipt' && <ReceiptModal onClose={() => setModal(null)} onDone={() => { setModal(null); stock.reload(); alerts.reload(); }} />}
      {modal === 'adjust' && <AdjustModal onClose={() => setModal(null)} onDone={() => { setModal(null); stock.reload(); }} />}
      {modal === 'transfer' && <TransferModal onClose={() => setModal(null)} onDone={() => { setModal(null); stock.reload(); alerts.reload(); }} />}
    </Shell>
  );
}

function ProductPicker({ productId, onChange }: { productId: string; onChange: (id: string) => void }) {
  const products = useApiData<{ rows: { id: string; sku: string; name: string }[] }>(() => api.get('/api/products', { limit: 300 }), []);
  return (
    <select className="select" value={productId} onChange={(e) => onChange(e.target.value)} aria-label="Product">
      <option value="">Choose a product…</option>
      {(products.data?.rows ?? []).map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>)}
    </select>
  );
}

function WarehousePicker({ value, onChange, exclude }: { value: string; onChange: (id: string) => void; exclude?: string }) {
  const warehouses = useApiData<{ id: string; name: string }[]>(() => api.get('/api/warehouses'), []);
  return (
    <select className="select" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Warehouse">
      <option value="">Choose a warehouse…</option>
      {(warehouses.data ?? []).filter((w) => w.id !== exclude).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
    </select>
  );
}

function useMutationModal(onDone: () => void) {
  const { run, busy } = useAction();
  return { run, busy, onDone };
}

function ReceiptModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { run, busy } = useMutationModal(onDone);
  const [warehouseId, setWarehouseId] = useState('');
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('10');
  const [reason, setReason] = useState('');
  return (
    <Modal title="Receive stock" onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !warehouseId || !productId || Number(qty) < 1}
          onClick={() => run(() => api.post('/api/stock/receipts', {
            warehouseId, productId, qty: Number(qty), reason: reason.trim() || undefined,
          }, { 'Idempotency-Key': newIdempotencyKey() }), 'Stock received').then((ok) => ok && onDone())}>
          {busy ? 'Receiving…' : 'Receive'}
        </button>
      </>}>
      <Field label="Warehouse"><WarehousePicker value={warehouseId} onChange={setWarehouseId} /></Field>
      <Field label="Product"><ProductPicker productId={productId} onChange={setProductId} /></Field>
      <Field label="Quantity"><input className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
      <Field label="Reason" hint="Optional — e.g. purchase order number."><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <p className="small text-muted">Sent with an idempotency key: a double-clicked submit can never book the receipt twice.</p>
    </Modal>
  );
}

function AdjustModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { run, busy } = useMutationModal(onDone);
  const [warehouseId, setWarehouseId] = useState('');
  const [productId, setProductId] = useState('');
  const [newOnHand, setNewOnHand] = useState('');
  const [reason, setReason] = useState('');
  return (
    <Modal title="Adjust counted stock" onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !warehouseId || !productId || newOnHand === '' || reason.trim().length < 3}
          onClick={() => run(() => api.post('/api/stock/adjustments', {
            warehouseId, productId, newOnHand: Number(newOnHand), reason: reason.trim(),
          }, { 'Idempotency-Key': newIdempotencyKey() }), 'Stock adjusted').then((ok) => ok && onDone())}>
          Apply adjustment
        </button>
      </>}>
      <Field label="Warehouse"><WarehousePicker value={warehouseId} onChange={setWarehouseId} /></Field>
      <Field label="Product"><ProductPicker productId={productId} onChange={setProductId} /></Field>
      <Field label="Counted on-hand" hint="The ledger records the difference as an immutable adjustment.">
        <input className="input" type="number" min={0} value={newOnHand} onChange={(e) => setNewOnHand(e.target.value)} />
      </Field>
      <Field label="Reason" hint="Required — at least 3 characters.">
        <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Cycle count 2026-12" />
      </Field>
    </Modal>
  );
}

function TransferModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { run, busy } = useMutationModal(onDone);
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('1');
  const [reason, setReason] = useState('');
  return (
    <Modal title="Transfer stock" onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !fromId || !toId || fromId === toId || !productId || Number(qty) < 1}
          onClick={() => run(() => api.post('/api/stock/transfers', {
            fromWarehouseId: fromId, toWarehouseId: toId, productId, qty: Number(qty), reason: reason.trim() || undefined,
          }, { 'Idempotency-Key': newIdempotencyKey() }), 'Stock transferred').then((ok) => ok && onDone())}>
          {busy ? 'Transferring…' : 'Transfer'}
        </button>
      </>}>
      <div className="grid cols-2">
        <Field label="From"><WarehousePicker value={fromId} onChange={setFromId} /></Field>
        <Field label="To"><WarehousePicker value={toId} onChange={setToId} exclude={fromId} /></Field>
      </div>
      <Field label="Product"><ProductPicker productId={productId} onChange={setProductId} /></Field>
      <Field label="Quantity"><input className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
      <Field label="Reason" hint="Optional."><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <p className="small text-muted">Both legs share one transfer id and are written in a single transaction — see them paired in the movement ledger.</p>
    </Modal>
  );
}