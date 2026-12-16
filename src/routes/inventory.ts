import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../http.ts';
import { requirePerm, requireWrite } from '../http.ts';
import { parse, uuidish, pagination } from '../validate.ts';
import { notFound, conflict } from '../errors.ts';
import { newId } from '../ids.ts';
import { publishChange, audit, idempotencyKey } from './helpers.ts';
import { withIdempotency } from '../services/idempotency.ts';
import * as inv from '../services/inventory.ts';
import { enqueue } from '../jobs/queue.ts';

const warehouseSchema = z.object({
  name: z.string().min(1).max(120),
  code: z.string().min(1).max(30),
  regionId: uuidish.nullish(),
  address: z.string().max(300).nullish(),
}).strict();

const productSchema = z.object({
  sku: z.string().min(1).max(60),
  name: z.string().min(1).max(200),
  category: z.string().min(1).max(60).default('general'),
  unit: z.string().min(1).max(20).default('pcs'),
  reorderPoint: z.number().int().min(0).max(1_000_000).default(0),
  unitCostCents: z.number().int().min(0).max(100_000_00).default(0),
}).strict();

const receiptSchema = z.object({
  warehouseId: uuidish,
  productId: uuidish,
  qty: z.number().int().min(1).max(1_000_000),
  reason: z.string().max(500).optional(),
}).strict();

const adjustmentSchema = z.object({
  warehouseId: uuidish,
  productId: uuidish,
  newOnHand: z.number().int().min(0).max(1_000_000),
  reason: z.string().min(3).max(500),
}).strict();

const transferSchema = z.object({
  fromWarehouseId: uuidish,
  toWarehouseId: uuidish,
  productId: uuidish,
  qty: z.number().int().min(1).max(1_000_000),
  reason: z.string().max(500).optional(),
}).strict();

const reserveSchema = z.object({
  lines: z.array(z.object({
    warehouseId: uuidish,
    productId: uuidish,
    qty: z.number().int().min(1).max(100_000),
  }).strict()).min(1).max(20),
}).strict();

function assertWoReservable(db: Deps['db'], orgId: string, workOrderId: string): Record<string, unknown> {
  const wo = db.get('SELECT id, status, number FROM work_orders WHERE id = ? AND org_id = ?', workOrderId, orgId);
  if (!wo) throw notFound('Work order not found');
  if (!['draft','assigned','scheduled','in_progress'].includes(String(wo.status))) {
    throw conflict(`Cannot reserve inventory for a ${wo.status} work order`, 'wo_invalid_state');
  }
  return wo;
}

export function inventoryRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, clock } = deps;

  const actorOf = (ctx: { orgId: string; userId: string }) => ({ orgId: ctx.orgId, actorId: ctx.userId });

  // ---------- warehouses & products ----------

  app.get('/api/warehouses', async (req) => {
    const ctx = requirePerm(req, deps, 'inventory:read');
    return db.all(
      `SELECT w.*, r.name AS region_name,
              (SELECT COUNT(*) FROM stock_levels sl WHERE sl.warehouse_id = w.id) AS tracked_items
         FROM warehouses w LEFT JOIN regions r ON r.id = w.region_id
        WHERE w.org_id = ? ORDER BY w.name`, ctx.orgId);
  });

  app.post('/api/warehouses', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'inventory:write');
    const body = parse(warehouseSchema, req.body);
    if (db.get('SELECT 1 AS x FROM warehouses WHERE org_id = ? AND code = ?', ctx.orgId, body.code)) {
      throw conflict('Warehouse code already exists', 'code_taken');
    }
    const id = newId('wh');
    db.run('INSERT INTO warehouses (id, org_id, name, code, region_id, address, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, ctx.orgId, body.name, body.code, body.regionId ?? null, body.address ?? null, clock.now());
    audit(deps, ctx, { action: 'warehouse.created', resourceType: 'warehouse', resourceId: id, after: body });
    publishChange(deps, ctx, 'inventory.updated', { kind: 'warehouse', id });
    return reply.code(201).send(db.get('SELECT * FROM warehouses WHERE id = ?', id));
  });

  app.get('/api/products', async (req) => {
    const ctx = requirePerm(req, deps, 'inventory:read');
    const q = parse(z.object({ search: z.string().max(200).optional(), ...pagination }), req.query);
    const where = ['p.org_id = ?'];
    const params: unknown[] = [ctx.orgId];
    if (q.search) {
      where.push('(p.sku LIKE ? OR p.name LIKE ?)');
      const like = `%${q.search.replace(/[%_]/g, (m) => `\\${m}`)}%`;
      params.push(like, like);
    }
    const clause = where.join(' AND ');
    const total = Number(db.get(`SELECT COUNT(*) AS c FROM products p WHERE ${clause}`, ...params)?.c ?? 0);
    const rows = db.all(
      `SELECT p.*, COALESCE(SUM(sl.on_hand), 0) AS total_on_hand, COALESCE(SUM(sl.reserved), 0) AS total_reserved
         FROM products p LEFT JOIN stock_levels sl ON sl.product_id = p.id
        WHERE ${clause}
        GROUP BY p.id ORDER BY p.sku LIMIT ? OFFSET ?`,
      ...params, q.limit, q.offset);
    return { rows, total, limit: q.limit, offset: q.offset };
  });

  app.post('/api/products', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'inventory:write');
    const body = parse(productSchema, req.body);
    if (db.get('SELECT 1 AS x FROM products WHERE org_id = ? AND sku = ?', ctx.orgId, body.sku)) {
      throw conflict('SKU already exists in this organization', 'sku_taken');
    }
    const id = newId('prd');
    db.run(
      `INSERT INTO products (id, org_id, sku, name, category, unit, reorder_point, unit_cost_cents, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, ctx.orgId, body.sku, body.name, body.category ?? 'general', body.unit ?? 'pcs',
      body.reorderPoint ?? 0, body.unitCostCents ?? 0, clock.now());
    audit(deps, ctx, { action: 'product.created', resourceType: 'product', resourceId: id, after: body });
    return reply.code(201).send(db.get('SELECT * FROM products WHERE id = ?', id));
  });

  // ---------- stock levels ----------

  app.get('/api/stock', async (req) => {
    const ctx = requirePerm(req, deps, 'inventory:read');
    const q = parse(z.object({
      warehouseId: uuidish.optional(),
      productId: uuidish.optional(),
      lowStock: z.enum(['true']).optional(),
      search: z.string().max(200).optional(),
      ...pagination,
    }), req.query);
    const where = ['sl.org_id = ?'];
    const params: unknown[] = [ctx.orgId];
    if (q.warehouseId) { where.push('sl.warehouse_id = ?'); params.push(q.warehouseId); }
    if (q.productId) { where.push('sl.product_id = ?'); params.push(q.productId); }
    if (q.lowStock === 'true') where.push('p.reorder_point > 0 AND (sl.on_hand - sl.reserved) <= p.reorder_point');
    if (q.search) {
      where.push('(p.sku LIKE ? OR p.name LIKE ?)');
      const like = `%${q.search.replace(/[%_]/g, (m) => `\\${m}`)}%`;
      params.push(like, like);
    }
    const clause = where.join(' AND ');
    const total = Number(db.get(
      `SELECT COUNT(*) AS c FROM stock_levels sl JOIN products p ON p.id = sl.product_id WHERE ${clause}`, ...params)?.c ?? 0);
    const rows = db.all(
      `SELECT sl.*, p.sku, p.name AS product_name, p.unit, p.reorder_point,
              w.name AS warehouse_name, w.code AS warehouse_code,
              (sl.on_hand - sl.reserved) AS available
         FROM stock_levels sl
         JOIN products p ON p.id = sl.product_id
         JOIN warehouses w ON w.id = sl.warehouse_id
        WHERE ${clause} AND (sl.on_hand > 0 OR sl.reserved > 0 OR p.reorder_point > 0)
        ORDER BY w.code, p.sku LIMIT ? OFFSET ?`,
      ...params, q.limit, q.offset);
    return { rows, total, limit: q.limit, offset: q.offset };
  });

  // ---------- movements (immutable ledger history) ----------

  app.get('/api/stock/movements', async (req) => {
    const ctx = requirePerm(req, deps, 'inventory:read');
    const q = parse(z.object({
      warehouseId: uuidish.optional(),
      productId: uuidish.optional(),
      kind: z.enum(['receipt','issue','transfer_in','transfer_out','adjustment','reserve','reserve_release','reserve_consume']).optional(),
      transferId: z.string().max(64).optional(),
      from: z.coerce.number().int().optional(),
      to: z.coerce.number().int().optional(),
      ...pagination,
    }), req.query);
    const where = ['m.org_id = ?'];
    const params: unknown[] = [ctx.orgId];
    if (q.warehouseId) { where.push('m.warehouse_id = ?'); params.push(q.warehouseId); }
    if (q.productId) { where.push('m.product_id = ?'); params.push(q.productId); }
    if (q.kind) { where.push('m.kind = ?'); params.push(q.kind); }
    if (q.transferId) { where.push('m.transfer_id = ?'); params.push(q.transferId); }
    if (q.from !== undefined) { where.push('m.created_at >= ?'); params.push(q.from); }
    if (q.to !== undefined) { where.push('m.created_at <= ?'); params.push(q.to); }
    const clause = where.join(' AND ');
    const total = Number(db.get(`SELECT COUNT(*) AS c FROM inventory_movements m WHERE ${clause}`, ...params)?.c ?? 0);
    const rows = db.all(
      `SELECT m.*, p.sku, p.name AS product_name, w.name AS warehouse_name, u.name AS actor_name
         FROM inventory_movements m
         JOIN products p ON p.id = m.product_id
         JOIN warehouses w ON w.id = m.warehouse_id
         LEFT JOIN users u ON u.id = m.actor_id
        WHERE ${clause}
        ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?`,
      ...params, q.limit, q.offset);
    return { rows, total, limit: q.limit, offset: q.offset };
  });

  // ---------- mutations ----------

  app.post('/api/stock/receipts', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'inventory:write');
    const body = parse(receiptSchema, req.body);
    const key = idempotencyKey(req);
    const result = withIdempotency(db, clock, {
      orgId: ctx.orgId, scope: 'inventory.receipt', key, userId: ctx.userId, request: body,
      fn: () => {
        const movement = db.tx(() => inv.receiveStock(db, clock, actorOf(ctx), body));
        audit(deps, ctx, {
          action: 'inventory.receipt', resourceType: 'product', resourceId: body.productId,
          after: { warehouse_id: body.warehouseId, qty: body.qty, reason: body.reason ?? null },
        });
        return { status: 201, body: { movement } };
      },
    });
    publishChange(deps, ctx, 'inventory.updated', { kind: 'receipt', productId: body.productId });
    return reply.code(result.status).send(result.body);
  });

  app.post('/api/stock/adjustments', async (req) => {
    const ctx = requireWrite(req, deps, 'inventory:write');
    const body = parse(adjustmentSchema, req.body);
    const key = idempotencyKey(req);
    const result = withIdempotency(db, clock, {
      orgId: ctx.orgId, scope: 'inventory.adjustment', key, userId: ctx.userId, request: body,
      fn: () => {
        const movement = db.tx(() => inv.adjustStock(db, clock, actorOf(ctx), body));
        audit(deps, ctx, {
          action: 'inventory.adjustment', resourceType: 'product', resourceId: body.productId,
          after: { warehouse_id: body.warehouseId, new_on_hand: body.newOnHand, reason: body.reason },
        });
        return { status: 200, body: { movement } };
      },
    });
    publishChange(deps, ctx, 'inventory.updated', { kind: 'adjustment', productId: body.productId });
    return result.body;
  });

  app.post('/api/stock/transfers', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'inventory:transfer');
    const body = parse(transferSchema, req.body);
    const key = idempotencyKey(req);
    const result = withIdempotency(db, clock, {
      orgId: ctx.orgId, scope: 'inventory.transfer', key, userId: ctx.userId, request: body,
      fn: () => {
        const out = db.tx(() => inv.transferStock(db, clock, actorOf(ctx), body));
        audit(deps, ctx, {
          action: 'inventory.transfer', resourceType: 'product', resourceId: body.productId,
          after: { from: body.fromWarehouseId, to: body.toWarehouseId, qty: body.qty, transfer_id: out.transferId },
        });
        return { status: 201, body: out };
      },
    });
    publishChange(deps, ctx, 'inventory.updated', { kind: 'transfer', productId: body.productId });
    return reply.code(result.status).send(result.body);
  });

  // ---------- reservations ----------

  app.post('/api/work-orders/:id/reservations', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'inventory:write');
    const { id } = parse(z.object({ id: uuidish }), req.params);
    const body = parse(reserveSchema, req.body);
    assertWoReservable(db, ctx.orgId, id);
    const key = idempotencyKey(req);
    const result = withIdempotency(db, clock, {
      orgId: ctx.orgId, scope: 'inventory.reserve', key, userId: ctx.userId, request: { workOrderId: id, ...body },
      fn: () => {
        const out = db.tx(() => inv.reserveStock(db, clock, actorOf(ctx), { workOrderId: id, lines: body.lines.map((l) => ({ warehouseId: l.warehouseId, productId: l.productId, qty: l.qty })) }));
        audit(deps, ctx, {
          action: 'inventory.reserved', resourceType: 'work_order', resourceId: id,
          after: { reservations: out.reservations },
        });
        return { status: 201, body: out };
      },
    });
    publishChange(deps, ctx, 'inventory.updated', { kind: 'reserve', workOrderId: id });
    return reply.code(result.status).send(result.body);
  });

  app.get('/api/reservations', async (req) => {
    const ctx = requirePerm(req, deps, 'inventory:read');
    const q = parse(z.object({
      workOrderId: uuidish.optional(),
      status: z.enum(['active','consumed','released']).optional(),
      ...pagination,
    }), req.query);
    const where = ['r.org_id = ?'];
    const params: unknown[] = [ctx.orgId];
    if (q.workOrderId) { where.push('r.work_order_id = ?'); params.push(q.workOrderId); }
    if (q.status) { where.push('r.status = ?'); params.push(q.status); }
    const clause = where.join(' AND ');
    const total = Number(db.get(`SELECT COUNT(*) AS c FROM inventory_reservations r WHERE ${clause}`, ...params)?.c ?? 0);
    const rows = db.all(
      `SELECT r.*, p.sku, p.name AS product_name, w.name AS warehouse_name, wo.number AS work_order_number
         FROM inventory_reservations r
         JOIN products p ON p.id = r.product_id
         JOIN warehouses w ON w.id = r.warehouse_id
         JOIN work_orders wo ON wo.id = r.work_order_id
        WHERE ${clause} ORDER BY r.created_at DESC LIMIT ? OFFSET ?`,
      ...params, q.limit, q.offset);
    return { rows, total, limit: q.limit, offset: q.offset };
  });

  app.post('/api/reservations/:reservationId/release', async (req) => {
    const ctx = requireWrite(req, deps, 'inventory:write');
    const { reservationId } = parse(z.object({ reservationId: uuidish }), req.params);
    const key = idempotencyKey(req);
    const result = withIdempotency(db, clock, {
      orgId: ctx.orgId, scope: 'inventory.release', key, userId: ctx.userId, request: { reservationId },
      fn: () => {
        const movement = db.tx(() => {
          const res = db.get('SELECT id, org_id, work_order_id FROM inventory_reservations WHERE id = ? AND org_id = ?', reservationId, ctx.orgId);
          if (!res) throw notFound('Reservation not found');
          const mv = inv.releaseReservation(db, clock, actorOf(ctx), reservationId);
          audit(deps, ctx, {
            action: 'inventory.reservation_released', resourceType: 'reservation', resourceId: reservationId,
            before: { status: 'active' }, after: { status: 'released' },
          });
          return mv;
        });
        return { status: 200, body: { movement } };
      },
    });
    publishChange(deps, ctx, 'inventory.updated', { kind: 'release', reservationId });
    return result.body;
  });

  app.post('/api/reservations/:reservationId/consume', async (req) => {
    const ctx = requireWrite(req, deps, 'inventory:write');
    const { reservationId } = parse(z.object({ reservationId: uuidish }), req.params);
    const key = idempotencyKey(req);
    const result = withIdempotency(db, clock, {
      orgId: ctx.orgId, scope: 'inventory.consume', key, userId: ctx.userId, request: { reservationId },
      fn: () => {
        const movement = db.tx(() => {
          const res = db.get('SELECT id, org_id FROM inventory_reservations WHERE id = ? AND org_id = ?', reservationId, ctx.orgId);
          if (!res) throw notFound('Reservation not found');
          const mv = inv.consumeReservation(db, clock, actorOf(ctx), reservationId);
          audit(deps, ctx, {
            action: 'inventory.reservation_consumed', resourceType: 'reservation', resourceId: reservationId,
            before: { status: 'active' }, after: { status: 'consumed' },
          });
          return mv;
        });
        return { status: 200, body: { movement } };
      },
    });
    publishChange(deps, ctx, 'inventory.updated', { kind: 'consume', reservationId });
    return result.body;
  });

  // ---------- alerts ----------

  app.get('/api/inventory/alerts', async (req) => {
    const ctx = requirePerm(req, deps, 'inventory:read');
    const low = inv.lowStockLevels(db, ctx.orgId);
    const alerts = db.all(
      'SELECT * FROM inventory_alerts WHERE org_id = ? AND resolved = 0 ORDER BY created_at DESC LIMIT 100', ctx.orgId);
    return { low_stock: low, alerts };
  });

  app.post('/api/inventory/scan', async (req, reply) => {
    const ctx = requireWrite(req, deps, 'inventory:write');
    const { created } = enqueue(db, clock, {
      type: 'low_stock_scan',
      orgId: ctx.orgId,
      dedupeKey: `low_stock_scan:${ctx.orgId}:${Math.floor(clock.now() / 60_000)}`,
    });
    audit(deps, ctx, { action: 'inventory.scan_requested', resourceType: 'org', resourceId: ctx.orgId, after: { queued: created } });
    return reply.code(202).send({ queued: created });
  });
}