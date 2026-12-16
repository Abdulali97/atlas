import type { Db } from '../db.ts';
import type { Clock } from '../clock.ts';
import { newId } from '../ids.ts';
import { conflict, notFound, badRequest } from '../errors.ts';

/**
 * Transactional inventory core.
 *
 * Design: `stock_levels` holds (on_hand, reserved) per warehouse+product with
 * CHECK constraints (on_hand >= 0, reserved >= 0, reserved <= on_hand). Every
 * mutation goes through `applyMovement`, which performs a *conditional*
 * SQL UPDATE (so oversell/over-release is impossible even under races) and
 * writes one immutable row to `inventory_movements`. The ledger is the source
 * of truth for history; stock_levels is the materialized current state.
 *
 * Invariants enforced here:
 *  - stock can never go negative               (CHECK + conditional UPDATE)
 *  - reservations can never exceed available   (WHERE on_hand - reserved >= qty)
 *  - a reservation cannot be consumed/released twice (status-guarded UPDATE,
 *    changes !== 1 → 409)
 *  - releases restore availability exactly     (reserved -= qty)
 *  - transfers are atomic                      (single transaction, two legs)
 *  - duplicate requests don't duplicate movements (idempotency keys, caller)
 *
 * All functions expect to run inside a transaction (they join an outer one).
 */

export interface ActorInfo {
  orgId: string;
  actorId: string | null;
}

export interface MovementRow {
  id: string;
  kind: string;
  warehouse_id: string;
  product_id: string;
  on_hand_delta: number;
  reserved_delta: number;
  qty: number;
}

interface ApplyMovementInput extends ActorInfo {
  warehouseId: string;
  productId: string;
  kind: string;
  onHandDelta: number;
  reservedDelta: number;
  reason?: string | null;
  transferId?: string | null;
  reservationId?: string | null;
  workOrderId?: string | null;
  idempotencyKey?: string | null;
  createdAt: number;
  /** When true, the UPDATE must affect exactly one row or the op throws. */
  requireStock?: boolean;
}

function ensureStockLevel(db: Db, orgId: string, warehouseId: string, productId: string, now: number): void {
  db.run(
    `INSERT INTO stock_levels (org_id, warehouse_id, product_id, on_hand, reserved, updated_at)
     VALUES (?, ?, ?, 0, 0, ?)
     ON CONFLICT(warehouse_id, product_id) DO NOTHING`,
    orgId,
    warehouseId,
    productId,
    now,
  );
}

function applyMovement(db: Db, input: ApplyMovementInput): MovementRow {
  const id = newId('mov');
  ensureStockLevel(db, input.orgId, input.warehouseId, input.productId, input.createdAt);
  const res = db.run(
    `UPDATE stock_levels
        SET on_hand = on_hand + ?, reserved = reserved + ?, updated_at = ?
      WHERE warehouse_id = ? AND product_id = ?
        AND (on_hand + ?) >= 0 AND (reserved + ?) >= 0 AND (reserved + ?) <= (on_hand + ?)`,
    input.onHandDelta,
    input.reservedDelta,
    input.createdAt,
    input.warehouseId,
    input.productId,
    input.onHandDelta,
    input.reservedDelta,
    input.reservedDelta,
    input.onHandDelta,
  );
  if (Number(res.changes) !== 1) {
    throw conflict(
      `Inventory operation would violate stock invariants (${input.kind} on ${input.warehouseId}/${input.productId})`,
      'inventory_invariant',
    );
  }
  db.run(
    `INSERT INTO inventory_movements
       (id, org_id, warehouse_id, product_id, kind, on_hand_delta, reserved_delta,
        transfer_id, reservation_id, work_order_id, idempotency_key, reason, actor_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.orgId,
    input.warehouseId,
    input.productId,
    input.kind,
    input.onHandDelta,
    input.reservedDelta,
    input.transferId ?? null,
    input.reservationId ?? null,
    input.workOrderId ?? null,
    input.idempotencyKey ?? null,
    input.reason ?? null,
    input.actorId,
    input.createdAt,
  );
  return {
    id,
    kind: input.kind,
    warehouse_id: input.warehouseId,
    product_id: input.productId,
    on_hand_delta: input.onHandDelta,
    reserved_delta: input.reservedDelta,
    qty: Math.abs(input.onHandDelta) || Math.abs(input.reservedDelta),
  };
}

function assertOrgScoped(db: Db, orgId: string, table: 'warehouses' | 'products' | 'work_orders', id: string): void {
  const row = db.get(`SELECT 1 AS x FROM ${table} WHERE id = ? AND org_id = ?`, id, orgId);
  if (!row) throw notFound(`${table.replace(/s$/, '')} not found in your organization`);
}

// ---------- operations ----------

export function receiveStock(
  db: Db,
  clock: Clock,
  actor: ActorInfo,
  input: { warehouseId: string; productId: string; qty: number; reason?: string; idempotencyKey?: string | null },
): MovementRow {
  assertOrgScoped(db, actor.orgId, 'warehouses', input.warehouseId);
  assertOrgScoped(db, actor.orgId, 'products', input.productId);
  if (!Number.isInteger(input.qty) || input.qty <= 0) throw badRequest('qty must be a positive integer');
  return applyMovement(db, {
    ...actor,
    warehouseId: input.warehouseId,
    productId: input.productId,
    kind: 'receipt',
    onHandDelta: input.qty,
    reservedDelta: 0,
    reason: input.reason ?? 'receipt',
    idempotencyKey: input.idempotencyKey ?? null,
    createdAt: clock.now(),
  });
}

export function adjustStock(
  db: Db,
  clock: Clock,
  actor: ActorInfo,
  input: { warehouseId: string; productId: string; newOnHand: number; reason: string; idempotencyKey?: string | null },
): MovementRow {
  assertOrgScoped(db, actor.orgId, 'warehouses', input.warehouseId);
  assertOrgScoped(db, actor.orgId, 'products', input.productId);
  const current = db.get(
    'SELECT on_hand FROM stock_levels WHERE warehouse_id = ? AND product_id = ?',
    input.warehouseId,
    input.productId,
  );
  const cur = Number(current?.on_hand ?? 0);
  const delta = input.newOnHand - cur;
  if (delta === 0) throw badRequest('Adjustment does not change stock');
  const row = applyMovement(db, {
    ...actor,
    warehouseId: input.warehouseId,
    productId: input.productId,
    kind: 'adjustment',
    onHandDelta: delta,
    reservedDelta: 0,
    reason: input.reason,
    idempotencyKey: input.idempotencyKey ?? null,
    createdAt: clock.now(),
  });
  return row;
}

export interface ReservationLine {
  warehouseId: string;
  productId: string;
  qty: number;
}

export function reserveStock(
  db: Db,
  clock: Clock,
  actor: ActorInfo,
  input: { workOrderId: string; lines: ReservationLine[]; idempotencyKey?: string | null },
): { reservations: { id: string; warehouse_id: string; product_id: string; qty: number }[]; movements: MovementRow[] } {
  assertOrgScoped(db, actor.orgId, 'work_orders', input.workOrderId);
  if (input.lines.length === 0) throw badRequest('At least one reservation line is required');
  const now = clock.now();
  const reservations: { id: string; warehouse_id: string; product_id: string; qty: number }[] = [];
  const movements: MovementRow[] = [];
  for (const line of input.lines) {
    if (!Number.isInteger(line.qty) || line.qty <= 0) throw badRequest('Reservation qty must be a positive integer');
    assertOrgScoped(db, actor.orgId, 'warehouses', line.warehouseId);
    assertOrgScoped(db, actor.orgId, 'products', line.productId);
    // One active reservation per (work order, warehouse, product).
    const dup = db.get(
      `SELECT 1 AS x FROM inventory_reservations
        WHERE work_order_id = ? AND warehouse_id = ? AND product_id = ? AND status = 'active'`,
      input.workOrderId, line.warehouseId, line.productId,
    );
    if (dup) throw conflict('Work order already has an active reservation for this item at this warehouse', 'duplicate_reservation');
    const movement = applyMovement(db, {
      ...actor,
      warehouseId: line.warehouseId,
      productId: line.productId,
      kind: 'reserve',
      onHandDelta: 0,
      reservedDelta: line.qty,
      reason: `reserved for work order ${input.workOrderId}`,
      workOrderId: input.workOrderId,
      idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:r:${line.warehouseId}:${line.productId}` : null,
      createdAt: now,
    });
    const rid = newId('res');
    db.run(
      `INSERT INTO inventory_reservations (id, org_id, work_order_id, warehouse_id, product_id, qty, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      rid, actor.orgId, input.workOrderId, line.warehouseId, line.productId, line.qty, now, now,
    );
    db.run('UPDATE inventory_movements SET reservation_id = ? WHERE id = ?', rid, movement.id);
    reservations.push({ id: rid, warehouse_id: line.warehouseId, product_id: line.productId, qty: line.qty });
    movements.push(movement);
  }
  return { reservations, movements };
}

function flipReservation(db: Db, orgId: string, reservationId: string, to: 'consumed' | 'released', now: number): Record<string, unknown> {
  const res = db.get('SELECT * FROM inventory_reservations WHERE id = ? AND org_id = ?', reservationId, orgId);
  if (!res) throw notFound('Reservation not found');
  if (String(res.status) !== 'active') {
    throw conflict(`Reservation is already ${res.status}; cannot ${to === 'consumed' ? 'consume' : 'release'} twice`, 'reservation_not_active');
  }
  // Status-guarded flip: exactly one caller can win.
  const flip = db.run(
    "UPDATE inventory_reservations SET status = ?, decided_at = ?, updated_at = ? WHERE id = ? AND status = 'active'",
    to, now, now, reservationId,
  );
  if (Number(flip.changes) !== 1) {
    throw conflict('Reservation state changed concurrently', 'reservation_conflict');
  }
  return res;
}

export function releaseReservation(
  db: Db,
  clock: Clock,
  actor: ActorInfo,
  reservationId: string,
): MovementRow {
  const now = clock.now();
  const res = flipReservation(db, actor.orgId, reservationId, 'released', now);
  return applyMovement(db, {
    ...actor,
    warehouseId: String(res.warehouse_id),
    productId: String(res.product_id),
    kind: 'reserve_release',
    onHandDelta: 0,
    reservedDelta: -Number(res.qty),
    reason: 'reservation released',
    reservationId,
    workOrderId: String(res.work_order_id),
    createdAt: now,
  });
}

export function consumeReservation(
  db: Db,
  clock: Clock,
  actor: ActorInfo,
  reservationId: string,
): MovementRow {
  const now = clock.now();
  const res = flipReservation(db, actor.orgId, reservationId, 'consumed', now);
  return applyMovement(db, {
    ...actor,
    warehouseId: String(res.warehouse_id),
    productId: String(res.product_id),
    kind: 'reserve_consume',
    onHandDelta: -Number(res.qty),
    reservedDelta: -Number(res.qty),
    reason: 'reservation consumed by work order',
    reservationId,
    workOrderId: String(res.work_order_id),
    createdAt: now,
  });
}

/** Consume every active reservation on a work order (used at completion). */
export function consumeActiveForWorkOrder(db: Db, clock: Clock, actor: ActorInfo, workOrderId: string): MovementRow[] {
  const active = db.all(
    "SELECT id FROM inventory_reservations WHERE org_id = ? AND work_order_id = ? AND status = 'active' ORDER BY created_at",
    actor.orgId,
    workOrderId,
  );
  return active.map((r) => consumeReservation(db, clock, actor, String(r.id)));
}

export function releaseActiveForWorkOrder(db: Db, clock: Clock, actor: ActorInfo, workOrderId: string): MovementRow[] {
  const active = db.all(
    "SELECT id FROM inventory_reservations WHERE org_id = ? AND work_order_id = ? AND status = 'active' ORDER BY created_at",
    actor.orgId,
    workOrderId,
  );
  return active.map((r) => releaseReservation(db, clock, actor, String(r.id)));
}

export function transferStock(
  db: Db,
  clock: Clock,
  actor: ActorInfo,
  input: { fromWarehouseId: string; toWarehouseId: string; productId: string; qty: number; reason?: string; idempotencyKey?: string | null },
): { transferId: string; movements: MovementRow[] } {
  if (input.fromWarehouseId === input.toWarehouseId) throw badRequest('Source and destination warehouses must differ');
  if (!Number.isInteger(input.qty) || input.qty <= 0) throw badRequest('qty must be a positive integer');
  assertOrgScoped(db, actor.orgId, 'warehouses', input.fromWarehouseId);
  assertOrgScoped(db, actor.orgId, 'warehouses', input.toWarehouseId);
  assertOrgScoped(db, actor.orgId, 'products', input.productId);
  const now = clock.now();
  const transferId = newId('xfer');

  // Decrement source by AVAILABLE qty only (reserved stock must not move).
  const src = db.get(
    'SELECT on_hand, reserved FROM stock_levels WHERE warehouse_id = ? AND product_id = ?',
    input.fromWarehouseId, input.productId,
  );
  const available = Number(src?.on_hand ?? 0) - Number(src?.reserved ?? 0);
  if (available < input.qty) {
    throw conflict(
      `Insufficient available stock at source warehouse (available ${available}, requested ${input.qty})`,
      'insufficient_stock',
      { available, requested: input.qty },
    );
  }
  const out = applyMovement(db, {
    ...actor,
    warehouseId: input.fromWarehouseId,
    productId: input.productId,
    kind: 'transfer_out',
    onHandDelta: -input.qty,
    reservedDelta: 0,
    reason: input.reason ?? `transfer to ${input.toWarehouseId}`,
    transferId,
    idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:out` : null,
    createdAt: now,
  });
  const inn = applyMovement(db, {
    ...actor,
    warehouseId: input.toWarehouseId,
    productId: input.productId,
    kind: 'transfer_in',
    onHandDelta: input.qty,
    reservedDelta: 0,
    reason: input.reason ?? `transfer from ${input.fromWarehouseId}`,
    transferId,
    idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:in` : null,
    createdAt: now,
  });
  return { transferId, movements: [out, inn] };
}

export function lowStockLevels(db: Db, orgId: string): Record<string, unknown>[] {
  return db.all(
    `SELECT sl.warehouse_id, sl.product_id, p.sku, p.name AS product_name, p.unit,
            p.reorder_point, sl.on_hand, sl.reserved, (sl.on_hand - sl.reserved) AS available,
            w.name AS warehouse_name, w.code AS warehouse_code
       FROM stock_levels sl
       JOIN products p ON p.id = sl.product_id
       JOIN warehouses w ON w.id = sl.warehouse_id
      WHERE sl.org_id = ? AND p.reorder_point > 0
        AND (sl.on_hand - sl.reserved) <= p.reorder_point
      ORDER BY (sl.on_hand - sl.reserved) ASC`,
    orgId,
  );
}