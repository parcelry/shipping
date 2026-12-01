import { Pool, PoolClient } from 'pg';
import { Envelope } from '../events/envelope';
import { Address, CarrierStatus, Label, OrderLine, ServiceLevel, Shipment, ShipmentStatus, TrackingEvent } from '../types';

export type Db = Pool | PoolClient;

export interface NewShipment {
  id: string;
  orderId: string;
  orderNumber: string | null;
  customerId: string;
  reservationId: string | null;
  warehouseCode: string | null;
  serviceLevel: ServiceLevel;
  preferredCarrier: string | null;
  weightGrams: number;
  shipTo: Address;
  lines: OrderLine[];
  correlationId: string | null;
  firstRetryAt: Date;
}

export interface ShipmentFilter {
  customerId?: string | null;
  status?: ShipmentStatus;
  orderId?: string;
  limit: number;
  offset: number;
}

export interface LabelDetails {
  carrier: string;
  service: string;
  trackingNumber: string;
  trackingUrl: string | null;
  carrierLabelId: string;
  costCents: number;
  currency: string;
}

export interface OutboxRow {
  id: number;
  eventId: string;
  eventType: string;
  payload: Envelope<unknown>;
}

/** Read side used by the HTTP API. Kept small so handlers can be tested with a fake. */
export interface ShipmentReader {
  listShipments(filter: ShipmentFilter): Promise<{ items: Shipment[]; total: number }>;
  getShipment(id: string): Promise<Shipment | null>;
  listByOrder(orderId: string): Promise<Shipment[]>;
  getLabel(shipmentId: string): Promise<Label | null>;
  listTrackingEvents(shipmentId: string): Promise<TrackingEvent[]>;
}

const SHIPMENT_COLUMNS = `
  id, order_id, order_number, customer_id, reservation_id, warehouse_code, status, service_level,
  preferred_carrier, carrier, service, tracking_number, tracking_url, carrier_label_id, cost_cents,
  currency, weight_grams, ship_to, lines, label_attempts, last_error, next_attempt_at,
  reservation_committed_at, carrier_status, correlation_id, created_at, updated_at, shipped_at,
  delivered_at, voided_at`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapShipment(row: any): Shipment {
  return {
    id: row.id,
    orderId: row.order_id,
    orderNumber: row.order_number,
    customerId: row.customer_id,
    reservationId: row.reservation_id,
    warehouseCode: row.warehouse_code,
    status: row.status,
    serviceLevel: row.service_level,
    preferredCarrier: row.preferred_carrier,
    carrier: row.carrier,
    service: row.service,
    trackingNumber: row.tracking_number,
    trackingUrl: row.tracking_url,
    carrierLabelId: row.carrier_label_id,
    costCents: row.cost_cents,
    currency: row.currency,
    weightGrams: row.weight_grams,
    shipTo: row.ship_to,
    lines: row.lines,
    labelAttempts: row.label_attempts,
    lastError: row.last_error,
    nextAttemptAt: row.next_attempt_at,
    reservationCommittedAt: row.reservation_committed_at,
    carrierStatus: row.carrier_status,
    correlationId: row.correlation_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    shippedAt: row.shipped_at,
    deliveredAt: row.delivered_at,
    voidedAt: row.voided_at,
  };
}

export class ShipmentRepository implements ShipmentReader {
  constructor(private readonly pool: Pool) {}

  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async tx<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  // ---- consumer idempotency ------------------------------------------------

  /** Returns false when the event was already handled. */
  async markProcessed(eventId: string, eventType: string, db: Db = this.pool): Promise<boolean> {
    const res = await db.query(
      'INSERT INTO processed_events (event_id, event_type) VALUES ($1, $2) ON CONFLICT (event_id) DO NOTHING',
      [eventId, eventType],
    );
    return res.rowCount === 1;
  }

  async isProcessed(eventId: string): Promise<boolean> {
    const res = await this.pool.query('SELECT 1 FROM processed_events WHERE event_id = $1', [eventId]);
    return res.rowCount === 1;
  }

  // ---- shipments -----------------------------------------------------------

  /** Returns null when a shipment for the order already exists. */
  async insertPending(db: Db, s: NewShipment): Promise<Shipment | null> {
    const res = await db.query(
      `INSERT INTO shipments (
         id, order_id, order_number, customer_id, reservation_id, warehouse_code, status, service_level,
         preferred_carrier, weight_grams, ship_to, lines, correlation_id, next_attempt_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (order_id) DO NOTHING
       RETURNING ${SHIPMENT_COLUMNS}`,
      [
        s.id,
        s.orderId,
        s.orderNumber,
        s.customerId,
        s.reservationId,
        s.warehouseCode,
        s.serviceLevel,
        s.preferredCarrier,
        s.weightGrams,
        JSON.stringify(s.shipTo),
        JSON.stringify(s.lines),
        s.correlationId,
        s.firstRetryAt,
      ],
    );
    return res.rows[0] ? mapShipment(res.rows[0]) : null;
  }

  async getShipment(id: string, db: Db = this.pool): Promise<Shipment | null> {
    const res = await db.query(`SELECT ${SHIPMENT_COLUMNS} FROM shipments WHERE id = $1`, [id]);
    return res.rows[0] ? mapShipment(res.rows[0]) : null;
  }

  async lockShipment(db: Db, id: string): Promise<Shipment | null> {
    const res = await db.query(`SELECT ${SHIPMENT_COLUMNS} FROM shipments WHERE id = $1 FOR UPDATE`, [id]);
    return res.rows[0] ? mapShipment(res.rows[0]) : null;
  }

  async getByOrderId(orderId: string, db: Db = this.pool): Promise<Shipment | null> {
    const res = await db.query(`SELECT ${SHIPMENT_COLUMNS} FROM shipments WHERE order_id = $1`, [orderId]);
    return res.rows[0] ? mapShipment(res.rows[0]) : null;
  }

  async listByOrder(orderId: string): Promise<Shipment[]> {
    const res = await this.pool.query(
      `SELECT ${SHIPMENT_COLUMNS} FROM shipments WHERE order_id = $1 ORDER BY created_at`,
      [orderId],
    );
    return res.rows.map(mapShipment);
  }

  async listShipments(filter: ShipmentFilter): Promise<{ items: Shipment[]; total: number }> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.customerId) {
      params.push(filter.customerId);
      where.push(`customer_id = $${params.length}`);
    }
    if (filter.status) {
      params.push(filter.status);
      where.push(`status = $${params.length}`);
    }
    if (filter.orderId) {
      params.push(filter.orderId);
      where.push(`order_id = $${params.length}`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = await this.pool.query(`SELECT count(*) AS n FROM shipments ${clause}`, params);
    const items = await this.pool.query(
      `SELECT ${SHIPMENT_COLUMNS} FROM shipments ${clause}
        ORDER BY created_at DESC, id
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, filter.offset],
    );
    return { items: items.rows.map(mapShipment), total: total.rows[0].n };
  }

  async setLabelCreated(db: Db, id: string, label: LabelDetails): Promise<boolean> {
    const res = await db.query(
      `UPDATE shipments
          SET status = 'label_created', carrier = $2, service = $3, tracking_number = $4, tracking_url = $5,
              carrier_label_id = $6, cost_cents = $7, currency = $8, last_error = NULL, next_attempt_at = NULL,
              carrier_status = 'label_created', updated_at = now()
        WHERE id = $1 AND status = 'pending'`,
      [id, label.carrier, label.service, label.trackingNumber, label.trackingUrl, label.carrierLabelId, label.costCents, label.currency],
    );
    return res.rowCount === 1;
  }

  /** Guarded status change; false when the row was not in `from` any more. */
  async setStatus(db: Db, id: string, from: ShipmentStatus, to: ShipmentStatus, at: Date = new Date()): Promise<boolean> {
    const stamp =
      to === 'shipped' ? ', shipped_at = $4' : to === 'delivered' ? ', delivered_at = $4' : to === 'voided' ? ', voided_at = $4' : '';
    const params: unknown[] = [id, from, to];
    if (stamp) params.push(at);
    const res = await db.query(
      `UPDATE shipments SET status = $3, updated_at = now()${stamp} WHERE id = $1 AND status = $2`,
      params,
    );
    return res.rowCount === 1;
  }

  async setReservationCommitted(db: Db, id: string, reservationId: string | null): Promise<void> {
    await db.query(
      `UPDATE shipments
          SET reservation_committed_at = COALESCE(reservation_committed_at, now()),
              reservation_id = COALESCE(reservation_id, $2),
              updated_at = now()
        WHERE id = $1`,
      [id, reservationId],
    );
  }

  /** Points an uncommitted shipment at another reservation. */
  async setReservation(db: Db, id: string, reservationId: string, warehouseCode: string | null): Promise<void> {
    await db.query(
      'UPDATE shipments SET reservation_id = $2, warehouse_code = $3, updated_at = now() WHERE id = $1',
      [id, reservationId, warehouseCode],
    );
  }

  async setCarrierStatus(db: Db, id: string, status: CarrierStatus): Promise<void> {
    await db.query(
      'UPDATE shipments SET carrier_status = $2, updated_at = now() WHERE id = $1 AND carrier_status IS DISTINCT FROM $2',
      [id, status],
    );
  }

  async recordLabelFailure(db: Db, id: string, attempts: number, lastError: string, nextAttemptAt: Date | null): Promise<void> {
    await db.query(
      'UPDATE shipments SET label_attempts = $2, last_error = $3, next_attempt_at = $4, updated_at = now() WHERE id = $1',
      [id, attempts, lastError.slice(0, 500), nextAttemptAt],
    );
  }

  /** Pending shipments whose label purchase is due for another try. */
  async listDueLabelRetries(limit: number, now: Date = new Date()): Promise<Shipment[]> {
    const res = await this.pool.query(
      `SELECT ${SHIPMENT_COLUMNS} FROM shipments
        WHERE status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= $1)
        ORDER BY created_at
        LIMIT $2`,
      [now, limit],
    );
    return res.rows.map(mapShipment);
  }

  /** Shipments the tracking poller still has to follow. */
  async listTrackable(limit: number): Promise<Shipment[]> {
    const res = await this.pool.query(
      `SELECT ${SHIPMENT_COLUMNS} FROM shipments
        WHERE status IN ('label_created', 'ready_for_pickup', 'shipped', 'in_transit')
          AND tracking_number IS NOT NULL
        ORDER BY updated_at
        LIMIT $1`,
      [limit],
    );
    return res.rows.map(mapShipment);
  }

  // ---- labels & tracking ---------------------------------------------------

  async insertLabel(db: Db, shipmentId: string, format: string, content: string): Promise<void> {
    await db.query(
      `INSERT INTO labels (shipment_id, format, content) VALUES ($1, $2, $3)
       ON CONFLICT (shipment_id) DO UPDATE SET format = EXCLUDED.format, content = EXCLUDED.content, created_at = now()`,
      [shipmentId, format, content],
    );
  }

  async getLabel(shipmentId: string): Promise<Label | null> {
    const res = await this.pool.query('SELECT shipment_id, format, content, created_at FROM labels WHERE shipment_id = $1', [
      shipmentId,
    ]);
    const row = res.rows[0];
    return row ? { shipmentId: row.shipment_id, format: row.format, content: row.content, createdAt: row.created_at } : null;
  }

  /** One event per status; a later report for the same status (the carrier's own timestamp) wins. */
  async addTrackingEvent(db: Db, shipmentId: string, ev: TrackingEvent): Promise<void> {
    await db.query(
      `INSERT INTO tracking_events (shipment_id, status, description, location, occurred_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (shipment_id, status) DO UPDATE
         SET description = EXCLUDED.description, location = EXCLUDED.location, occurred_at = EXCLUDED.occurred_at
       WHERE tracking_events.occurred_at IS DISTINCT FROM EXCLUDED.occurred_at`,
      [shipmentId, ev.status, ev.description, ev.location, ev.occurredAt],
    );
  }

  async listTrackingEvents(shipmentId: string, db: Db = this.pool): Promise<TrackingEvent[]> {
    const res = await db.query(
      'SELECT status, description, location, occurred_at FROM tracking_events WHERE shipment_id = $1 ORDER BY occurred_at, id',
      [shipmentId],
    );
    return res.rows.map((r) => ({
      status: r.status,
      description: r.description,
      location: r.location,
      occurredAt: r.occurred_at,
    }));
  }

  // ---- outbox --------------------------------------------------------------

  async enqueueEvent(db: Db, envelope: Envelope<unknown>): Promise<void> {
    await db.query('INSERT INTO outbox (event_id, event_type, payload) VALUES ($1, $2, $3)', [
      envelope.id,
      envelope.type,
      JSON.stringify(envelope),
    ]);
  }

  async lockUnpublished(db: Db, limit: number): Promise<OutboxRow[]> {
    const res = await db.query(
      `SELECT id, event_id, event_type, payload FROM outbox
        WHERE published_at IS NULL
        ORDER BY id
        LIMIT $1
        FOR UPDATE SKIP LOCKED`,
      [limit],
    );
    return res.rows.map((r) => ({ id: r.id, eventId: r.event_id, eventType: r.event_type, payload: r.payload }));
  }

  async markPublished(db: Db, ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    await db.query('UPDATE outbox SET published_at = now() WHERE id = ANY($1::bigint[])', [ids]);
  }

  async deletePublishedBefore(cutoff: Date): Promise<number> {
    const res = await this.pool.query('DELETE FROM outbox WHERE published_at IS NOT NULL AND published_at < $1', [cutoff]);
    return res.rowCount ?? 0;
  }

  async deleteProcessedBefore(cutoff: Date): Promise<number> {
    const res = await this.pool.query('DELETE FROM processed_events WHERE processed_at < $1', [cutoff]);
    return res.rowCount ?? 0;
  }
}
