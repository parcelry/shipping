import { randomUUID } from 'crypto';
import { FastifyInstance } from 'fastify';
import pino from 'pino';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CarrierRegistry } from '../../src/carriers/registry';
import { SandboxCarrierAdapter } from '../../src/carriers/sandbox';
import { CoreOrder, OrderSource } from '../../src/clients/coreApi';
import { SkuInfo, SkuSource } from '../../src/clients/inventory';
import { ShipmentRepository } from '../../src/db/repository';
import { Envelope, newEnvelope } from '../../src/events/envelope';
import { OutboxPublisher } from '../../src/events/outbox';
import { retryLabels } from '../../src/jobs/labelRetry';
import { pollTracking } from '../../src/jobs/trackingPoller';
import { buildSandboxApp } from '../../src/sandbox/app';
import { NotVoidableError, RetryableEventError, ShipmentService } from '../../src/shipments/service';
import { TEST_DATABASE_URL, setupDatabase, truncateAll } from '../helpers/db';
import { CUSTOMER_A, address } from '../helpers/fixtures';

const log = pino({ level: 'silent' });

class FakeOrders implements OrderSource {
  orders = new Map<string, CoreOrder>();
  down = false;
  calls = 0;
  async getOrder(orderId: string) {
    this.calls++;
    if (this.down) throw new Error('connect ECONNREFUSED');
    return this.orders.get(orderId) ?? null;
  }
}

class FakeSkus implements SkuSource {
  skus: SkuInfo[] = [
    { sku: 'MUG-01', weight_grams: 350 },
    { sku: 'TEE-M', weight_grams: 180 },
  ];
  down = false;
  async getSkus(_customerId: string, skus: string[]) {
    if (this.down) throw new Error('inventory unavailable');
    return this.skus.filter((s) => skus.includes(s.sku));
  }
}

describe.skipIf(!TEST_DATABASE_URL)('shipment workflow', () => {
  let pool: Pool;
  let repo: ShipmentRepository;
  let sandbox: FastifyInstance;
  let sandboxUrl: string;
  let carriers: CarrierRegistry;
  let orders: FakeOrders;
  let skus: FakeSkus;
  let service: ShipmentService;
  let clock: Date;
  let failLabels = false;

  const advanceClock = (seconds: number) => {
    clock = new Date(clock.getTime() + seconds * 1000);
  };
  const poll = () => pollTracking(repo, carriers, service, log);

  const outbox = async () =>
    (await pool.query('SELECT event_type, payload FROM outbox ORDER BY id')).rows.map((r) => r.payload as Envelope<Record<string, unknown>>);
  const outboxTypes = async () => (await outbox()).map((e) => e.type);

  function confirmedEvent(overrides: Record<string, unknown> = {}): Envelope {
    const orderId = randomUUID();
    return newEnvelope(
      'order.confirmed',
      {
        order_id: orderId,
        order_number: 'PO-000042',
        customer_id: CUSTOMER_A,
        reservation_id: randomUUID(),
        warehouse_code: 'AMS1',
        lines: [
          { sku: 'MUG-01', quantity: 2, unit_price_cents: 1250 },
          { sku: 'TEE-M', quantity: 1, unit_price_cents: 1900 },
        ],
        total_cents: 4400,
        currency: 'EUR',
        ship_to: address({ city: 'Berlin', country: 'DE', postal_code: '10115', region: 'BE' }),
        service_level: 'standard',
        ...overrides,
      },
      'corr-1',
    ) as Envelope;
  }

  function coreOrderFor(env: Envelope, overrides: Partial<CoreOrder> = {}): CoreOrder {
    const d = env.data as Record<string, never>;
    const order: CoreOrder = {
      id: d.order_id,
      order_number: d.order_number,
      customer_id: d.customer_id,
      status: 'confirmed',
      lines: d.lines,
      ship_to: d.ship_to,
      service_level: d.service_level,
      reservation_id: d.reservation_id,
      warehouse_code: d.warehouse_code,
      customer: { id: d.customer_id, name: 'Acme Mugs', shipping_prefs: { preferred_carrier: null, default_service_level: 'standard' } },
      ...overrides,
    };
    orders.orders.set(order.id, order);
    return order;
  }

  const committedEvent = (s: { id: string; orderId: string; reservationId: string | null }) =>
    newEnvelope('reservation.committed', {
      reservation_id: s.reservationId,
      order_id: s.orderId,
      shipment_id: s.id,
      warehouse_code: 'AMS1',
    }) as Envelope;

  async function createShipment(overrides: Record<string, unknown> = {}, core: Partial<CoreOrder> = {}) {
    const env = confirmedEvent(overrides);
    coreOrderFor(env, core);
    await service.handleOrderConfirmed(env);
    const s = await repo.getByOrderId((env.data as { order_id: string }).order_id);
    if (!s) throw new Error('shipment was not created');
    return { env, shipment: s };
  }

  beforeAll(async () => {
    pool = await setupDatabase();
    repo = new ShipmentRepository(pool);
    sandbox = buildSandboxApp({
      config: {
        logLevel: 'silent',
        port: 0,
        apiKey: 'it-key',
        pickupSeconds: 15,
        transitSeconds: 45,
        deliverySeconds: 120,
        labelFailureRate: 1,
        trackingUrlBase: 'http://carrier-sandbox:3900/track',
      },
      now: () => clock,
      // labelFailureRate is 1, so this decides per request whether a purchase fails
      random: () => (failLabels ? 0 : 1),
    });
    sandboxUrl = await sandbox.listen({ host: '127.0.0.1', port: 0 });
  });

  afterAll(async () => {
    await sandbox.close();
    await pool.end();
  });

  beforeEach(async () => {
    await truncateAll(pool);
    clock = new Date('2026-09-14T08:00:00Z');
    failLabels = false;
    orders = new FakeOrders();
    skus = new FakeSkus();
    carriers = new CarrierRegistry([new SandboxCarrierAdapter({ url: sandboxUrl, apiKey: 'it-key', timeoutMs: 2000 })]);
    service = new ShipmentService({
      repo,
      carriers,
      orders,
      skus,
      log,
      options: { labelRetrySeconds: 0, labelMaxAttempts: 5, defaultOriginCountry: 'NL', fallbackUnitWeightGrams: 500 },
    });
  });

  describe('order.confirmed', () => {
    it('creates a shipment with a label and announces it', async () => {
      const { shipment: s } = await createShipment();
      expect(s).toMatchObject({
        status: 'label_created',
        orderNumber: 'PO-000042',
        customerId: CUSTOMER_A,
        warehouseCode: 'AMS1',
        carrier: 'velo', // cheapest NL -> DE standard
        service: 'economy',
        costCents: 795,
        currency: 'EUR',
        weightGrams: 2 * 350 + 180,
        correlationId: 'corr-1',
      });
      expect(s.trackingNumber).toMatch(/^VL/);
      expect(s.trackingUrl).toContain(s.trackingNumber!);

      const label = await repo.getLabel(s.id);
      expect(label?.format).toBe('zpl');
      expect(label?.content).toContain(s.trackingNumber!);

      expect((await repo.listTrackingEvents(s.id)).map((e) => e.status)).toEqual(['label_created']);

      const events = await outbox();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'shipment.created', version: 2, source: 'shipping', correlation_id: 'corr-1' });
      expect(events[0].data).toEqual({
        shipment_id: s.id,
        order_id: s.orderId,
        customer_id: CUSTOMER_A,
        reservation_id: s.reservationId,
        warehouse_code: 'AMS1',
        carrier: 'velo',
        service: 'economy',
        tracking_number: s.trackingNumber,
        cost_cents: 795,
        currency: 'EUR',
      });
    });

    it('ignores a redelivered event', async () => {
      const { env } = await createShipment();
      await service.handleOrderConfirmed(env);
      expect((await pool.query('SELECT count(*) AS n FROM shipments')).rows[0].n).toBe(1);
      expect(await outboxTypes()).toEqual(['shipment.created']);
    });

    it('creates one shipment per order even for a second event', async () => {
      const { env } = await createShipment();
      await service.handleOrderConfirmed({ ...env, id: randomUUID() });
      expect((await pool.query('SELECT count(*) AS n FROM shipments')).rows[0].n).toBe(1);
      expect(await outboxTypes()).toEqual(['shipment.created']);
    });

    it('prefers core-api over the event for address and lines', async () => {
      const { shipment: s } = await createShipment(
        { ship_to: address({ city: 'Stale City', country: 'NL' }), lines: [{ sku: 'MUG-01', quantity: 9 }] },
        { ship_to: address({ city: 'Lyon', country: 'FR', postal_code: '69001' }), lines: [{ sku: 'TEE-M', quantity: 2 }] },
      );
      expect(s.shipTo).toMatchObject({ city: 'Lyon', country: 'FR', postal_code: '69001' });
      expect(s.lines).toEqual([{ sku: 'TEE-M', quantity: 2 }]);
      expect(s.weightGrams).toBe(360);
    });

    it("honours the customer's preferred carrier", async () => {
      const { shipment: s } = await createShipment(
        {},
        { customer: { shipping_prefs: { preferred_carrier: 'northwind', default_service_level: 'standard' } } },
      );
      expect(s.preferredCarrier).toBe('northwind');
      expect(s).toMatchObject({ carrier: 'northwind', service: 'ground', costCents: 895 });
    });

    it('buys an express service for express orders', async () => {
      const { shipment: s } = await createShipment({ service_level: 'express' });
      expect(s).toMatchObject({ serviceLevel: 'express', carrier: 'velo', service: 'priority' });
    });

    it('falls back to the event when core-api is down', async () => {
      orders.down = true;
      const env = confirmedEvent();
      await service.handleOrderConfirmed(env);
      const s = await repo.getByOrderId((env.data as { order_id: string }).order_id);
      expect(s).toMatchObject({ status: 'label_created', orderNumber: 'PO-000042', preferredCarrier: null });
      expect(s?.shipTo.city).toBe('Berlin');
    });

    it('accepts the old shipping_address key', async () => {
      orders.down = true;
      const env = confirmedEvent({ ship_to: undefined, shipping_address: address({ city: 'Gent', country: 'BE', postal_code: '9000' }) });
      await service.handleOrderConfirmed(env);
      const s = await repo.getByOrderId((env.data as { order_id: string }).order_id);
      expect(s?.status).toBe('label_created');
      expect(s?.shipTo).toMatchObject({ city: 'Gent', country: 'BE' });
    });

    it('fills gaps in the event from core-api', async () => {
      const env = confirmedEvent({ ship_to: undefined, lines: undefined, order_number: undefined });
      coreOrderFor(env, {
        order_number: 'PO-000777',
        ship_to: address({ city: 'Porto', country: 'PT', postal_code: '4000-001' }),
        lines: [{ sku: 'MUG-01', quantity: 1 }],
      });
      await service.handleOrderConfirmed(env);
      const s = await repo.getByOrderId((env.data as { order_id: string }).order_id);
      expect(s).toMatchObject({ orderNumber: 'PO-000777', weightGrams: 350 });
      expect(s?.shipTo.city).toBe('Porto');
    });

    it('asks for redelivery when neither source has an address', async () => {
      orders.down = true;
      const env = confirmedEvent({ ship_to: undefined });
      await expect(service.handleOrderConfirmed(env)).rejects.toBeInstanceOf(RetryableEventError);
      expect(await repo.isProcessed(env.id)).toBe(false);
    });

    it('uses 500 g per unit when inventory is down', async () => {
      skus.down = true;
      const { shipment: s } = await createShipment();
      expect(s.weightGrams).toBe(1500);
    });

    it('uses 500 g per unit for skus inventory does not know', async () => {
      skus.skus = [{ sku: 'MUG-01', weight_grams: 350 }];
      const { shipment: s } = await createShipment();
      expect(s.weightGrams).toBe(2 * 350 + 500);
    });

    it('does not ship an order that is already cancelled', async () => {
      const env = confirmedEvent();
      coreOrderFor(env, { status: 'cancelled' });
      await service.handleOrderConfirmed(env);
      expect(await repo.getByOrderId((env.data as { order_id: string }).order_id)).toBeNull();
      expect(await repo.isProcessed(env.id)).toBe(true);
    });
  });

  describe('order.confirmed after the reservation changed', () => {
    const created = async () => (await outbox()).filter((e) => e.type === 'shipment.created');
    const orderIdOf = (env: Envelope) => (env.data as { order_id: string }).order_id;
    /** core-api re-reserved the order and confirms it again */
    function reconfirm(env: Envelope, reservationId: string, warehouseCode = 'RTM1'): Envelope {
      coreOrderFor(env, { reservation_id: reservationId, warehouse_code: warehouseCode });
      return newEnvelope('order.confirmed', { ...env.data, reservation_id: reservationId, warehouse_code: warehouseCode }, 'corr-1') as Envelope;
    }

    it("announces core-api's reservation when the event's is stale", async () => {
      const stale = confirmedEvent();
      const current = randomUUID();
      coreOrderFor(stale, { reservation_id: current, warehouse_code: 'RTM1' });
      await service.handleOrderConfirmed(stale);

      const s = await repo.getByOrderId(orderIdOf(stale));
      expect(s).toMatchObject({ status: 'label_created', reservationId: current, warehouseCode: 'RTM1' });
      const events = await created();
      expect(events).toHaveLength(1);
      expect(events[0].data).toMatchObject({ shipment_id: s!.id, reservation_id: current, warehouse_code: 'RTM1' });

      // the confirmation that belongs to the current reservation changes nothing
      await service.handleOrderConfirmed(reconfirm(stale, current));
      expect(await outboxTypes()).toEqual(['shipment.created']);
    });

    it('announces a labelled shipment again with the new reservation', async () => {
      const { env, shipment: s } = await createShipment();
      const next = randomUUID();
      const second = reconfirm(env, next);
      await service.handleOrderConfirmed(second);
      await service.handleOrderConfirmed(second); // redelivery

      const after = await repo.getShipment(s.id);
      expect(after).toMatchObject({ status: 'label_created', reservationId: next, warehouseCode: 'RTM1' });
      expect((await pool.query('SELECT count(*) AS n FROM shipments')).rows[0].n).toBe(1);
      expect(await repo.isProcessed(second.id)).toBe(true);

      const events = await created();
      expect(await outboxTypes()).toEqual(['shipment.created', 'shipment.created']);
      expect(events[1].id).not.toBe(events[0].id);
      expect(events[0].data.reservation_id).toBe(s.reservationId);
      expect(events[1].data).toEqual({
        shipment_id: s.id,
        order_id: s.orderId,
        customer_id: CUSTOMER_A,
        reservation_id: next,
        warehouse_code: 'RTM1',
        carrier: 'velo',
        service: 'economy',
        tracking_number: s.trackingNumber,
        cost_cents: 795,
        currency: 'EUR',
      });

      // inventory commits the new reservation and the shipment moves on
      await service.handleReservationCommitted(committedEvent(after!));
      expect((await repo.getShipment(s.id))?.status).toBe('ready_for_pickup');
    });

    it('publishes nothing when the reservation is unchanged', async () => {
      const { env, shipment: s } = await createShipment();
      await service.handleOrderConfirmed(reconfirm(env, s.reservationId!, 'AMS1'));
      expect(await outboxTypes()).toEqual(['shipment.created']);
      expect(await repo.getShipment(s.id)).toMatchObject({ reservationId: s.reservationId, warehouseCode: 'AMS1' });
    });

    it("keeps core-api's reservation when a stale event arrives last", async () => {
      const { env, shipment: s } = await createShipment();
      const stale = newEnvelope('order.confirmed', { ...env.data, reservation_id: randomUUID() }, 'corr-1') as Envelope;
      await service.handleOrderConfirmed(stale);
      expect(await outboxTypes()).toEqual(['shipment.created']);
      expect((await repo.getShipment(s.id))?.reservationId).toBe(s.reservationId);
    });

    it('uses the event when core-api is down', async () => {
      const { env, shipment: s } = await createShipment();
      const next = randomUUID();
      const second = reconfirm(env, next);
      orders.down = true;
      await service.handleOrderConfirmed(second);
      expect((await repo.getShipment(s.id))?.reservationId).toBe(next);
      expect((await created()).map((e) => e.data.reservation_id)).toEqual([s.reservationId, next]);
    });

    it('leaves a shipment alone once it is ready for pickup', async () => {
      const { env, shipment: s } = await createShipment();
      await service.handleReservationCommitted(committedEvent(s));
      await service.handleOrderConfirmed(reconfirm(env, randomUUID()));
      expect(await repo.getShipment(s.id)).toMatchObject({
        status: 'ready_for_pickup',
        reservationId: s.reservationId,
        warehouseCode: 'AMS1',
      });
      expect(await outboxTypes()).toEqual(['shipment.created']);
    });

    it('announces only the new reservation when the label is still being retried', async () => {
      failLabels = true;
      const { env, shipment: s } = await createShipment();
      expect(s.status).toBe('pending');
      const next = randomUUID();
      await service.handleOrderConfirmed(reconfirm(env, next));
      expect(await outboxTypes()).toEqual([]);

      failLabels = false;
      await retryLabels(repo, service, log);
      const events = await created();
      expect(events).toHaveLength(1);
      expect(events[0].data).toMatchObject({ shipment_id: s.id, reservation_id: next, warehouse_code: 'RTM1' });
    });

    it('does not ship an order that is on hold', async () => {
      const stale = confirmedEvent();
      coreOrderFor(stale, { status: 'on_hold', reservation_id: null, warehouse_code: null });
      await service.handleOrderConfirmed(stale);
      expect(await repo.getByOrderId(orderIdOf(stale))).toBeNull();
      expect(await repo.isProcessed(stale.id)).toBe(true);
      expect(await outboxTypes()).toEqual([]);

      // the confirmation that follows the new reservation creates the shipment
      const next = randomUUID();
      await service.handleOrderConfirmed(reconfirm(stale, next, 'AMS1'));
      expect(await repo.getByOrderId(orderIdOf(stale))).toMatchObject({ status: 'label_created', reservationId: next });
      expect((await created()).map((e) => e.data.reservation_id)).toEqual([next]);
    });
  });

  describe('label purchase failures', () => {
    it('keeps the shipment pending and retries', async () => {
      failLabels = true;
      const { shipment: s } = await createShipment();
      expect(s).toMatchObject({ status: 'pending', labelAttempts: 1, trackingNumber: null });
      expect(s.lastError).toMatch(/temporarily unavailable/);
      expect(await outboxTypes()).toEqual([]);

      failLabels = false;
      expect(await retryLabels(repo, service, log)).toBe(1);
      const after = await repo.getShipment(s.id);
      expect(after).toMatchObject({ status: 'label_created', lastError: null, nextAttemptAt: null });
      expect(await outboxTypes()).toEqual(['shipment.created']);
    });

    it('gives up after five attempts with shipment.exception', async () => {
      failLabels = true;
      const { shipment: s } = await createShipment();
      for (let i = 0; i < 6; i++) await retryLabels(repo, service, log);

      const after = await repo.getShipment(s.id);
      expect(after).toMatchObject({ status: 'exception', labelAttempts: 5 });
      const events = await outbox();
      expect(events.map((e) => e.type)).toEqual(['shipment.exception']);
      expect(events[0].data).toMatchObject({
        shipment_id: s.id,
        order_id: s.orderId,
        customer_id: CUSTOMER_A,
        code: 'label_purchase_failed',
      });
      expect(events[0].data.message).toMatch(/after 5 attempts/);

      // nothing left to retry
      expect(await retryLabels(repo, service, log)).toBe(0);
    });

    it('does not retry before the backoff has passed', async () => {
      failLabels = true;
      const slow = new ShipmentService({
        repo,
        carriers,
        orders,
        skus,
        log,
        options: { labelRetrySeconds: 600, labelMaxAttempts: 5, defaultOriginCountry: 'NL', fallbackUnitWeightGrams: 500 },
      });
      const env = confirmedEvent();
      coreOrderFor(env);
      await slow.handleOrderConfirmed(env);
      expect(await retryLabels(repo, slow, log)).toBe(0);
    });
  });

  describe('reservation.committed and tracking', () => {
    it('runs the happy path and publishes shipped and delivered exactly once', async () => {
      const { shipment: s } = await createShipment();

      await service.handleReservationCommitted(committedEvent(s));
      expect((await repo.getShipment(s.id))?.status).toBe('ready_for_pickup');

      await poll();
      expect((await repo.getShipment(s.id))?.status).toBe('ready_for_pickup');

      advanceClock(20);
      await poll();
      await poll();
      const shipped = await repo.getShipment(s.id);
      expect(shipped?.status).toBe('shipped');
      expect(shipped?.shippedAt?.toISOString()).toBe('2026-09-14T08:00:15.000Z');

      advanceClock(30);
      await poll();
      expect((await repo.getShipment(s.id))?.status).toBe('in_transit');

      advanceClock(100);
      await poll();
      await poll();
      await poll();
      const delivered = await repo.getShipment(s.id);
      expect(delivered?.status).toBe('delivered');
      expect(delivered?.deliveredAt?.toISOString()).toBe('2026-09-14T08:02:00.000Z');

      const events = await outbox();
      expect(events.map((e) => e.type)).toEqual(['shipment.created', 'shipment.shipped', 'shipment.delivered']);
      expect(events[1].data).toEqual({
        shipment_id: s.id,
        order_id: s.orderId,
        customer_id: CUSTOMER_A,
        carrier: 'velo',
        service: 'economy',
        tracking_number: s.trackingNumber,
        tracking_url: s.trackingUrl,
        shipped_at: '2026-09-14T08:00:15.000Z',
      });
      expect(events[2].data).toEqual({
        shipment_id: s.id,
        order_id: s.orderId,
        customer_id: CUSTOMER_A,
        tracking_number: s.trackingNumber,
        delivered_at: '2026-09-14T08:02:00.000Z',
      });

      expect((await repo.listTrackingEvents(s.id)).map((e) => e.status)).toEqual([
        'label_created',
        'picked_up',
        'in_transit',
        'delivered',
      ]);
      // delivered shipments are not polled any more
      expect(await repo.listTrackable(10)).toEqual([]);
    });

    it('ignores a duplicate reservation.committed', async () => {
      const { shipment: s } = await createShipment();
      const env = committedEvent(s);
      await service.handleReservationCommitted(env);
      await service.handleReservationCommitted(env);
      await service.handleReservationCommitted({ ...env, id: randomUUID() });
      expect((await repo.getShipment(s.id))?.status).toBe('ready_for_pickup');
    });

    it('finds the shipment by order id when the event has no shipment id', async () => {
      const { shipment: s } = await createShipment();
      await service.handleReservationCommitted(
        newEnvelope('reservation.committed', { reservation_id: s.reservationId, order_id: s.orderId }) as Envelope,
      );
      expect((await repo.getShipment(s.id))?.status).toBe('ready_for_pickup');
    });

    it('still ships when the carrier picked up before the commit arrived', async () => {
      const { shipment: s } = await createShipment();

      advanceClock(20); // carrier already has it
      await poll();
      const waiting = await repo.getShipment(s.id);
      expect(waiting).toMatchObject({ status: 'label_created', carrierStatus: 'picked_up' });
      expect(await outboxTypes()).toEqual(['shipment.created']);

      await service.handleReservationCommitted(committedEvent(s));
      const after = await repo.getShipment(s.id);
      expect(after?.status).toBe('shipped');
      expect(after?.shippedAt?.toISOString()).toBe('2026-09-14T08:00:15.000Z');
      expect(await outboxTypes()).toEqual(['shipment.created', 'shipment.shipped']);

      await poll();
      expect(await outboxTypes()).toEqual(['shipment.created', 'shipment.shipped']);
    });

    it('catches up when the commit arrives after delivery', async () => {
      const { shipment: s } = await createShipment();
      advanceClock(300);
      await poll();
      expect((await repo.getShipment(s.id))?.status).toBe('label_created');

      await service.handleReservationCommitted(committedEvent(s));
      expect((await repo.getShipment(s.id))?.status).toBe('delivered');
      expect(await outboxTypes()).toEqual(['shipment.created', 'shipment.shipped', 'shipment.delivered']);
    });

    it('ships on the next poll when the commit arrives between polls', async () => {
      const { shipment: s } = await createShipment();
      await service.handleReservationCommitted(committedEvent(s));
      advanceClock(50); // straight to in_transit, the poller never saw picked_up
      await poll();
      expect((await repo.getShipment(s.id))?.status).toBe('in_transit');
      expect(await outboxTypes()).toEqual(['shipment.created', 'shipment.shipped']);
    });

    it('remembers a commit that arrives while the label is still being retried', async () => {
      failLabels = true;
      const { shipment: s } = await createShipment();
      expect(s.status).toBe('pending');

      await service.handleReservationCommitted(committedEvent(s));
      expect((await repo.getShipment(s.id))?.status).toBe('pending');

      failLabels = false;
      await retryLabels(repo, service, log);
      expect((await repo.getShipment(s.id))?.status).toBe('ready_for_pickup');
    });

    it('asks for redelivery when the shipment does not exist yet', async () => {
      const env = newEnvelope('reservation.committed', { reservation_id: randomUUID(), order_id: randomUUID(), shipment_id: randomUUID() });
      await expect(service.handleReservationCommitted(env as Envelope)).rejects.toBeInstanceOf(RetryableEventError);
      expect(await repo.isProcessed(env.id)).toBe(false);
    });

    it('keeps tracking working across a carrier-sandbox restart', async () => {
      const { shipment: s } = await createShipment();
      await service.handleReservationCommitted(committedEvent(s));

      const fresh = buildSandboxApp({
        config: {
          logLevel: 'silent',
          port: 0,
          apiKey: 'it-key',
          pickupSeconds: 15,
          transitSeconds: 45,
          deliverySeconds: 120,
          labelFailureRate: 0,
          trackingUrlBase: 'http://carrier-sandbox:3900/track',
        },
        now: () => clock,
      });
      const url = await fresh.listen({ host: '127.0.0.1', port: 0 });
      try {
        const restarted = new CarrierRegistry([new SandboxCarrierAdapter({ url, apiKey: 'it-key' })]);
        advanceClock(200);
        await pollTracking(repo, restarted, service, log);
        expect((await repo.getShipment(s.id))?.status).toBe('delivered');
      } finally {
        await fresh.close();
      }
    });
  });

  describe('order.cancelled and void', () => {
    const cancelledEvent = (orderId: string) =>
      newEnvelope('order.cancelled', { order_id: orderId, order_number: 'PO-000042', customer_id: CUSTOMER_A, reservation_id: null, reason: 'customer_request' }) as Envelope;

    it('voids the label and announces it', async () => {
      const { shipment: s } = await createShipment();
      const env = cancelledEvent(s.orderId);
      await service.handleOrderCancelled(env);
      await service.handleOrderCancelled(env);

      const after = await repo.getShipment(s.id);
      expect(after?.status).toBe('voided');
      expect(after?.voidedAt).toBeInstanceOf(Date);
      const events = await outbox();
      expect(events.map((e) => e.type)).toEqual(['shipment.created', 'shipment.voided']);
      expect(events[1].data).toEqual({ shipment_id: s.id, order_id: s.orderId, reason: 'customer_request' });

      // the carrier knows too
      const tracking = await carriers.forCarrier('velo')!.getTracking(s.trackingNumber!);
      expect(tracking.status).toBe('voided');
      // and we stopped polling it
      expect(await repo.listTrackable(10)).toEqual([]);
    });

    it('leaves a shipment alone once the carrier has it', async () => {
      const { shipment: s } = await createShipment();
      await service.handleReservationCommitted(committedEvent(s));
      advanceClock(20);
      await poll();

      await service.handleOrderCancelled(cancelledEvent(s.orderId));
      expect((await repo.getShipment(s.id))?.status).toBe('shipped');
      expect(await outboxTypes()).not.toContain('shipment.voided');
    });

    it('refuses when the carrier already picked up but we have not polled yet', async () => {
      const { shipment: s } = await createShipment();
      await service.handleReservationCommitted(committedEvent(s));
      advanceClock(20);
      await expect(service.voidShipment(s.id, 'test')).rejects.toBeInstanceOf(NotVoidableError);
      expect((await repo.getShipment(s.id))?.status).toBe('ready_for_pickup');
    });

    it('voids a shipment that never got a label', async () => {
      failLabels = true;
      const { shipment: s } = await createShipment();
      await service.handleOrderCancelled(cancelledEvent(s.orderId));
      expect((await repo.getShipment(s.id))?.status).toBe('voided');
      expect(await retryLabels(repo, service, log)).toBe(0);
    });

    it('is a no-op for orders without a shipment', async () => {
      const env = cancelledEvent(randomUUID());
      await service.handleOrderCancelled(env);
      expect(await repo.isProcessed(env.id)).toBe(true);
      expect(await outboxTypes()).toEqual([]);
    });

    it('voidShipment is idempotent and reports unknown shipments', async () => {
      const { shipment: s } = await createShipment();
      await service.voidShipment(s.id, 'a');
      const again = await service.voidShipment(s.id, 'b');
      expect(again?.status).toBe('voided');
      expect((await outboxTypes()).filter((t) => t === 'shipment.voided')).toHaveLength(1);
      expect(await service.voidShipment(randomUUID(), 'c')).toBeNull();
    });
  });

  describe('quotes', () => {
    it('returns the cheapest eligible rate', async () => {
      const rate = await service.quote({ shipTo: { country: 'de', postal_code: '10115' }, serviceLevel: 'standard', weightGrams: 1200 });
      expect(rate).toMatchObject({ carrier: 'velo', service: 'economy', amountCents: 795 + 95, currency: 'EUR', estimatedDays: 5 });
    });
  });

  describe('outbox publisher', () => {
    class FakeConfirmChannel {
      published: Array<{ exchange: string; routingKey: string; body: Envelope; options: Record<string, unknown> }> = [];
      failConfirm = false;
      publish(exchange: string, routingKey: string, content: Buffer, options: Record<string, unknown>) {
        this.published.push({ exchange, routingKey, body: JSON.parse(content.toString()), options });
        return true;
      }
      async waitForConfirms() {
        if (this.failConfirm) throw new Error('nacked by broker');
      }
    }

    it('publishes pending events in order and only once', async () => {
      const { shipment: s } = await createShipment();
      await service.handleReservationCommitted(committedEvent(s));
      advanceClock(300);
      await poll();

      const channel = new FakeConfirmChannel();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const publisher = new OutboxPublisher(repo, channel as any, log);
      expect(await publisher.drain()).toBe(3);
      expect(await publisher.drain()).toBe(0);

      expect(channel.published.map((p) => p.routingKey)).toEqual(['shipment.created', 'shipment.shipped', 'shipment.delivered']);
      for (const p of channel.published) {
        expect(p.exchange).toBe('parcelry.events');
        expect(p.options).toMatchObject({ persistent: true, contentType: 'application/json', messageId: p.body.id });
        expect(p.body.type).toBe(p.routingKey);
      }
      const left = await pool.query('SELECT count(*) AS n FROM outbox WHERE published_at IS NULL');
      expect(left.rows[0].n).toBe(0);
    });

    it('keeps events when the broker does not confirm', async () => {
      await createShipment();
      const channel = new FakeConfirmChannel();
      channel.failConfirm = true;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const publisher = new OutboxPublisher(repo, channel as any, log);
      await expect(publisher.drain()).rejects.toThrowError(/nacked/);

      channel.failConfirm = false;
      expect(await publisher.drain()).toBe(1);
    });
  });
});
