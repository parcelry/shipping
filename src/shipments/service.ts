import { randomUUID } from 'crypto';
import { CarrierRegistry } from '../carriers/registry';
import { selectRate } from '../carriers/rates';
import { CarrierError, CarrierTracking, PurchasedLabel, Rate } from '../carriers/types';
import { CoreOrder, OrderSource } from '../clients/coreApi';
import { SkuInfo, SkuSource } from '../clients/inventory';
import { originCountry } from '../config';
import { Db, ShipmentRepository } from '../db/repository';
import { Envelope, newEnvelope } from '../events/envelope';
import { isZpl, renderLabel } from '../legacy/zpl';
import { Logger, errInfo } from '../logger';
import { Address, OrderLine, ServiceLevel, Shipment, isServiceLevel } from '../types';
import { planReservationChange, resolveReservation } from './reservation';
import { canVoid, planTransitions } from './stateMachine';
import { parcelWeightGrams } from './weight';

export interface ServiceOptions {
  labelRetrySeconds: number;
  labelMaxAttempts: number;
  defaultOriginCountry: string;
  fallbackUnitWeightGrams: number;
}

export interface ServiceDeps {
  repo: ShipmentRepository;
  carriers: CarrierRegistry;
  orders: OrderSource;
  skus: SkuSource;
  log: Logger;
  options: ServiceOptions;
}

export class NotVoidableError extends Error {
  constructor(public readonly status: string) {
    super(`shipment in status ${status} cannot be voided`);
    this.name = 'NotVoidableError';
  }
}

/** Thrown for events we cannot act on yet; the consumer redelivers. */
export class RetryableEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetryableEventError';
  }
}

interface OrderConfirmedData {
  order_id?: string;
  order_number?: string;
  customer_id?: string;
  reservation_id?: string | null;
  warehouse_code?: string | null;
  lines?: OrderLine[];
  ship_to?: Address;
  /** pre-v2 producers called it shipping_address */
  shipping_address?: Address;
  service_level?: string;
}

interface ReservationCommittedData {
  reservation_id?: string;
  order_id?: string;
  shipment_id?: string;
  warehouse_code?: string;
}

interface OrderCancelledData {
  order_id?: string;
  reservation_id?: string | null;
  reason?: string;
}

function validAddress(a: unknown): a is Address {
  if (typeof a !== 'object' || a === null) return false;
  const addr = a as Partial<Address>;
  return typeof addr.line1 === 'string' && typeof addr.city === 'string' && typeof addr.country === 'string';
}

function normaliseAddress(a: Address): Address {
  return {
    name: a.name ?? '',
    company: a.company ?? null,
    line1: a.line1,
    line2: a.line2 ?? null,
    city: a.city,
    region: a.region ?? '',
    postal_code: a.postal_code ?? '',
    country: a.country.toUpperCase(),
    phone: a.phone ?? null,
    email: a.email ?? null,
  };
}

function validLines(lines: unknown): lines is OrderLine[] {
  return Array.isArray(lines) && lines.length > 0 && lines.every((l) => l && typeof l.sku === 'string' && Number(l.quantity) > 0);
}

export class ShipmentService {
  private readonly repo: ShipmentRepository;
  private readonly carriers: CarrierRegistry;
  private readonly log: Logger;
  private readonly opts: ServiceOptions;

  constructor(private readonly deps: ServiceDeps) {
    this.repo = deps.repo;
    this.carriers = deps.carriers;
    this.log = deps.log;
    this.opts = deps.options;
  }

  // ---------------------------------------------------------------------------
  // order.confirmed
  // ---------------------------------------------------------------------------

  async handleOrderConfirmed(env: Envelope): Promise<void> {
    const data = env.data as OrderConfirmedData;
    const orderId = data.order_id;
    if (!orderId) {
      this.log.warn({ eventId: env.id }, 'order.confirmed without order_id, ignoring');
      return;
    }
    if (await this.repo.isProcessed(env.id)) return;

    // core-api owns the order; the event is only a trigger. If core-api is
    // not reachable we go with what the event carries rather than hold up
    // the shipment.
    let order: CoreOrder | null = null;
    try {
      order = await this.deps.orders.getOrder(orderId);
    } catch (err) {
      this.log.warn({ orderId, err: errInfo(err) }, 'core-api order lookup failed, using event data');
    }

    if (order?.status === 'cancelled') {
      this.log.info({ orderId }, 'order already cancelled, not creating a shipment');
      await this.repo.markProcessed(env.id, env.type);
      return;
    }
    if (order?.status === 'on_hold') {
      // No reservation at the moment; core-api confirms the order again once it has one.
      this.log.info({ orderId }, 'order on hold, not creating a shipment');
      await this.repo.markProcessed(env.id, env.type);
      return;
    }

    // core-api can confirm an order again with a new reservation after the
    // first one expired, so the event's reservation may be stale.
    const reservation = resolveReservation(order, data);

    if (await this.repo.getByOrderId(orderId)) {
      await this.repo.tx(async (db) => {
        if (!(await this.repo.markProcessed(env.id, env.type, db))) return;
        await this.syncReservation(db, orderId, reservation, env.id);
      });
      return;
    }

    const shipToRaw = order?.ship_to ?? data.ship_to ?? data.shipping_address;
    const lines = validLines(order?.lines) ? order.lines : data.lines;
    const customerId = order?.customer_id ?? data.customer_id;
    if (!validAddress(shipToRaw) || !validLines(lines) || !customerId) {
      // Nothing sensible to ship. Redelivery gives core-api a chance to answer.
      throw new RetryableEventError(`order ${orderId}: no usable ship_to/lines from core-api or event`);
    }

    const serviceLevelRaw = order?.service_level ?? data.service_level ?? order?.customer?.shipping_prefs?.default_service_level;
    const serviceLevel: ServiceLevel = isServiceLevel(serviceLevelRaw) ? serviceLevelRaw : 'standard';
    const weightGrams = await this.weigh(customerId, lines);

    const created = await this.repo.tx(async (db) => {
      if (!(await this.repo.markProcessed(env.id, env.type, db))) return null;
      const inserted = await this.repo.insertPending(db, {
        id: randomUUID(),
        orderId,
        orderNumber: order?.order_number ?? data.order_number ?? null,
        customerId,
        reservationId: reservation.reservationId,
        warehouseCode: reservation.warehouseCode,
        serviceLevel,
        preferredCarrier: order?.customer?.shipping_prefs?.preferred_carrier ?? null,
        weightGrams,
        shipTo: normaliseAddress(shipToRaw),
        lines: lines.map((l) => ({ sku: l.sku, quantity: Number(l.quantity) })),
        correlationId: env.correlation_id,
        firstRetryAt: new Date(Date.now() + this.opts.labelRetrySeconds * 1000),
      });
      // another order.confirmed for the order got there first
      if (!inserted) await this.syncReservation(db, orderId, reservation, env.id);
      return inserted;
    });

    if (!created) return;
    this.log.info({ shipmentId: created.id, orderId, weightGrams }, 'shipment created');

    // The shipment row is committed. A failed purchase is recorded on it and
    // picked up by the retry job, so it must not fail the event.
    await this.purchaseLabel(created.id);
  }

  /**
   * Brings an existing shipment in line with the order's current reservation.
   * Must run inside a transaction. Inventory can only commit the reservation
   * named in `shipment.created`, so a shipment that already announced its
   * label and still waits for the commit announces it again.
   */
  private async syncReservation(
    db: Db,
    orderId: string,
    reservation: { reservationId: string | null; warehouseCode: string | null },
    eventId: string,
  ): Promise<void> {
    const existing = await this.repo.getByOrderId(orderId, db);
    const current = existing ? await this.repo.lockShipment(db, existing.id) : null;
    const change = current ? planReservationChange(current, reservation.reservationId) : 'none';
    if (!current || change === 'none' || !reservation.reservationId) {
      this.log.info({ orderId, eventId }, 'shipment for order already exists');
      return;
    }
    const warehouseCode = reservation.warehouseCode ?? current.warehouseCode;
    await this.repo.setReservation(db, current.id, reservation.reservationId, warehouseCode);
    if (change === 'update_and_republish') {
      await this.repo.enqueueEvent(
        db,
        this.shipmentCreatedEvent({ ...current, reservationId: reservation.reservationId, warehouseCode }),
      );
    }
    this.log.info(
      { shipmentId: current.id, orderId, eventId, from: current.reservationId, to: reservation.reservationId, change },
      'shipment moved to the new reservation',
    );
  }

  private shipmentCreatedEvent(s: Shipment): Envelope<unknown> {
    return newEnvelope(
      'shipment.created',
      {
        shipment_id: s.id,
        order_id: s.orderId,
        customer_id: s.customerId,
        reservation_id: s.reservationId,
        warehouse_code: s.warehouseCode,
        carrier: s.carrier,
        service: s.service,
        tracking_number: s.trackingNumber,
        cost_cents: s.costCents,
        currency: s.currency,
      },
      s.correlationId,
    );
  }

  private async weigh(customerId: string, lines: OrderLine[]): Promise<number> {
    let skus: SkuInfo[] = [];
    try {
      skus = await this.deps.skus.getSkus(customerId, [...new Set(lines.map((l) => l.sku))]);
    } catch (err) {
      this.log.warn({ customerId, err: errInfo(err) }, 'inventory sku lookup failed, using fallback weights');
    }
    return parcelWeightGrams(lines, skus, this.opts.fallbackUnitWeightGrams);
  }

  // ---------------------------------------------------------------------------
  // label purchase (first attempt and retries)
  // ---------------------------------------------------------------------------

  /** Rate-shops and buys a label for a pending shipment. Never throws on carrier trouble. */
  async purchaseLabel(shipmentId: string): Promise<Shipment | null> {
    const shipment = await this.repo.getShipment(shipmentId);
    if (!shipment || shipment.status !== 'pending') return shipment;

    let rate: Rate;
    let label: PurchasedLabel;
    const adapterFor = (r: Rate) => this.carriers.byName(r.adapter) ?? this.carriers.forCarrier(r.carrier);
    try {
      const fromCountry = originCountry(shipment.warehouseCode, this.opts.defaultOriginCountry);
      const rates = await this.carriers.shop({
        fromCountry,
        toCountry: shipment.shipTo.country,
        toPostalCode: shipment.shipTo.postal_code,
        weightGrams: shipment.weightGrams,
        serviceLevel: shipment.serviceLevel,
      });
      const selected = selectRate(rates, {
        serviceLevel: shipment.serviceLevel,
        preferredCarrier: shipment.preferredCarrier,
      });
      if (!selected) throw new CarrierError('no carrier offers a rate for this shipment', 'no_rates');
      rate = selected;
      const adapter = adapterFor(rate);
      if (!adapter) throw new CarrierError(`no adapter for carrier ${rate.carrier}`, 'no_adapter', false);
      // TODO(SHIP-231): send the shipment id as an idempotency key once the
      // carrier API supports it; a crash between purchase and commit below
      // leaves an orphaned label at the carrier.
      label = await adapter.purchaseLabel({
        carrier: rate.carrier,
        service: rate.service,
        reference: shipment.orderNumber ?? shipment.orderId,
        shipTo: shipment.shipTo,
        weightGrams: shipment.weightGrams,
        fromCountry,
      });
    } catch (err) {
      await this.recordLabelFailure(shipment.id, err);
      return this.repo.getShipment(shipment.id);
    }

    const zpl =
      label.labelZpl && isZpl(label.labelZpl)
        ? label.labelZpl
        : renderLabel({
            carrier: rate.carrier,
            service: rate.service,
            trackingNumber: label.trackingNumber,
            reference: shipment.orderNumber,
            shipTo: shipment.shipTo,
            weightGrams: shipment.weightGrams,
            shipFrom: shipment.warehouseCode,
          });

    const stored = await this.repo.tx(async (db) => {
      const current = await this.repo.lockShipment(db, shipment.id);
      if (!current || current.status !== 'pending') return false;
      await this.repo.setLabelCreated(db, current.id, {
        carrier: rate.carrier,
        service: rate.service,
        trackingNumber: label.trackingNumber,
        trackingUrl: label.trackingUrl,
        carrierLabelId: label.labelId,
        costCents: label.amountCents,
        currency: label.currency,
      });
      await this.repo.insertLabel(db, current.id, 'zpl', zpl);
      await this.repo.addTrackingEvent(db, current.id, {
        status: 'label_created',
        description: 'Shipping label created',
        location: null,
        occurredAt: new Date(),
      });
      await this.repo.enqueueEvent(
        db,
        this.shipmentCreatedEvent({
          ...current,
          carrier: rate.carrier,
          service: rate.service,
          trackingNumber: label.trackingNumber,
          costCents: label.amountCents,
          currency: label.currency,
        }),
      );
      // reservation.committed may have overtaken us
      await this.advance(db, current.id);
      return true;
    });

    if (!stored) {
      // voided (order cancelled) while we were talking to the carrier
      this.log.warn({ shipmentId: shipment.id, labelId: label.labelId }, 'shipment no longer pending, voiding fresh label');
      await adapterFor(rate)
        ?.voidLabel(label.labelId)
        .catch((err) => this.log.error({ labelId: label.labelId, err: errInfo(err) }, 'could not void orphaned label'));
      return this.repo.getShipment(shipment.id);
    }

    this.log.info(
      { shipmentId: shipment.id, carrier: rate.carrier, service: rate.service, trackingNumber: label.trackingNumber },
      'label purchased',
    );
    return this.repo.getShipment(shipment.id);
  }

  private async recordLabelFailure(shipmentId: string, err: unknown): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    const code = err instanceof CarrierError ? err.code : 'label_purchase_failed';
    await this.repo.tx(async (db) => {
      const current = await this.repo.lockShipment(db, shipmentId);
      if (!current || current.status !== 'pending') return;
      const attempts = current.labelAttempts + 1;
      if (attempts >= this.opts.labelMaxAttempts) {
        await this.repo.recordLabelFailure(db, current.id, attempts, message, null);
        await this.repo.setStatus(db, current.id, 'pending', 'exception');
        await this.repo.enqueueEvent(
          db,
          newEnvelope(
            'shipment.exception',
            {
              shipment_id: current.id,
              order_id: current.orderId,
              customer_id: current.customerId,
              code: 'label_purchase_failed',
              message: `label purchase failed after ${attempts} attempts: ${message}`,
            },
            current.correlationId,
          ),
        );
        this.log.error({ shipmentId, attempts, code, err: message }, 'label purchase failed permanently');
        return;
      }
      const next = new Date(Date.now() + this.opts.labelRetrySeconds * attempts * 1000);
      await this.repo.recordLabelFailure(db, current.id, attempts, message, next);
      this.log.warn({ shipmentId, attempts, code, err: message, nextAttemptAt: next }, 'label purchase failed, will retry');
    });
  }

  // ---------------------------------------------------------------------------
  // reservation.committed
  // ---------------------------------------------------------------------------

  async handleReservationCommitted(env: Envelope): Promise<void> {
    const data = env.data as ReservationCommittedData;
    await this.repo.tx(async (db) => {
      let shipment = data.shipment_id ? await this.repo.lockShipment(db, data.shipment_id) : null;
      if (!shipment && data.order_id) {
        const byOrder = await this.repo.getByOrderId(data.order_id, db);
        shipment = byOrder ? await this.repo.lockShipment(db, byOrder.id) : null;
      }
      if (!shipment) {
        // order.confirmed still in flight on another delivery
        throw new RetryableEventError(
          `reservation.committed for unknown shipment ${data.shipment_id ?? '-'} / order ${data.order_id ?? '-'}`,
        );
      }
      if (!(await this.repo.markProcessed(env.id, env.type, db))) return;
      await this.repo.setReservationCommitted(db, shipment.id, data.reservation_id ?? null);
      const steps = await this.advance(db, shipment.id);
      this.log.info({ shipmentId: shipment.id, from: shipment.status, steps }, 'reservation committed');
    });
  }

  // ---------------------------------------------------------------------------
  // order.cancelled / manual void
  // ---------------------------------------------------------------------------

  async handleOrderCancelled(env: Envelope): Promise<void> {
    const data = env.data as OrderCancelledData;
    if (!data.order_id) return;
    if (await this.repo.isProcessed(env.id)) return;
    const shipment = await this.repo.getByOrderId(data.order_id);
    if (shipment) {
      try {
        await this.voidShipment(shipment.id, data.reason || 'order_cancelled');
      } catch (err) {
        if (!(err instanceof NotVoidableError)) throw err;
        this.log.warn({ shipmentId: shipment.id, status: err.status }, 'order cancelled but shipment can no longer be voided');
      }
    }
    await this.repo.markProcessed(env.id, env.type);
  }

  /**
   * Voids the label at the carrier and marks the shipment voided. Throws
   * NotVoidableError once the parcel is with the carrier.
   */
  async voidShipment(shipmentId: string, reason: string): Promise<Shipment | null> {
    const shipment = await this.repo.getShipment(shipmentId);
    if (!shipment) return null;
    if (shipment.status === 'voided') return shipment;
    if (!canVoid(shipment.status)) throw new NotVoidableError(shipment.status);

    if (shipment.carrier && shipment.carrierLabelId) {
      const adapter = this.carriers.forCarrier(shipment.carrier);
      try {
        await adapter?.voidLabel(shipment.carrierLabelId);
      } catch (err) {
        if (err instanceof CarrierError && err.code === 'already_picked_up') throw new NotVoidableError('shipped');
        throw err;
      }
    }

    await this.repo.tx(async (db) => {
      const current = await this.repo.lockShipment(db, shipmentId);
      if (!current || current.status === 'voided') return;
      if (!canVoid(current.status)) throw new NotVoidableError(current.status);
      await this.repo.setStatus(db, current.id, current.status, 'voided');
      await this.repo.addTrackingEvent(db, current.id, {
        status: 'voided',
        description: 'Shipment voided',
        location: null,
        occurredAt: new Date(),
      });
      await this.repo.enqueueEvent(
        db,
        newEnvelope('shipment.voided', { shipment_id: current.id, order_id: current.orderId, reason }, current.correlationId),
      );
    });
    this.log.info({ shipmentId, reason }, 'shipment voided');
    return this.repo.getShipment(shipmentId);
  }

  // ---------------------------------------------------------------------------
  // tracking
  // ---------------------------------------------------------------------------

  /** Stores what the carrier reported and moves the shipment along. */
  async applyTracking(shipmentId: string, tracking: CarrierTracking): Promise<string[]> {
    return this.repo.tx(async (db) => {
      const current = await this.repo.lockShipment(db, shipmentId);
      if (!current) return [];
      for (const ev of tracking.events) {
        if (Number.isNaN(ev.occurredAt.getTime())) continue;
        await this.repo.addTrackingEvent(db, current.id, ev);
      }
      if (tracking.status !== 'unknown') {
        await this.repo.setCarrierStatus(db, current.id, tracking.status);
      }
      return this.advance(db, current.id);
    });
  }

  /**
   * Applies every transition that is due for the shipment. Must run inside a
   * transaction that holds the row lock; events go to the outbox in the same
   * transaction so each is published exactly once.
   */
  private async advance(db: Db, shipmentId: string): Promise<string[]> {
    const s = await this.repo.getShipment(shipmentId, db);
    if (!s) return [];
    const steps = planTransitions({
      status: s.status,
      reservationCommitted: s.reservationCommittedAt !== null,
      carrierStatus: s.carrierStatus,
    });
    if (steps.length === 0) return [];

    const events = await this.repo.listTrackingEvents(s.id, db);
    const timeOf = (status: string) => events.find((e) => e.status === status)?.occurredAt ?? new Date();

    let from = s.status;
    const applied: string[] = [];
    for (const to of steps) {
      const at = to === 'shipped' ? timeOf('picked_up') : to === 'delivered' ? timeOf('delivered') : new Date();
      if (!(await this.repo.setStatus(db, s.id, from, to, at))) break;
      if (to === 'shipped') {
        await this.repo.enqueueEvent(
          db,
          newEnvelope(
            'shipment.shipped',
            {
              shipment_id: s.id,
              order_id: s.orderId,
              customer_id: s.customerId,
              carrier: s.carrier,
              service: s.service,
              tracking_number: s.trackingNumber,
              tracking_url: s.trackingUrl,
              shipped_at: at.toISOString(),
            },
            s.correlationId,
          ),
        );
      } else if (to === 'delivered') {
        await this.repo.enqueueEvent(
          db,
          newEnvelope(
            'shipment.delivered',
            {
              shipment_id: s.id,
              order_id: s.orderId,
              customer_id: s.customerId,
              tracking_number: s.trackingNumber,
              delivered_at: at.toISOString(),
            },
            s.correlationId,
          ),
        );
      }
      applied.push(to);
      from = to;
    }
    return applied;
  }

  // ---------------------------------------------------------------------------
  // quotes
  // ---------------------------------------------------------------------------

  async quote(req: { shipTo: { country: string; postal_code?: string }; serviceLevel: ServiceLevel; weightGrams: number }): Promise<Rate | null> {
    // FIXME(SHIP-207): quotes do not know the customer's preferred carrier or
    // the warehouse the order will ship from, so a quote can differ slightly
    // from the label we end up buying.
    const rates = await this.carriers.shop({
      fromCountry: this.opts.defaultOriginCountry,
      toCountry: req.shipTo.country.toUpperCase(),
      toPostalCode: req.shipTo.postal_code ?? '',
      weightGrams: req.weightGrams,
      serviceLevel: req.serviceLevel,
    });
    return selectRate(rates, { serviceLevel: req.serviceLevel });
  }
}
