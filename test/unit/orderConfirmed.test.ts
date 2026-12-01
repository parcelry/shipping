import { randomUUID } from 'crypto';
import pino from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { CarrierRegistry } from '../../src/carriers/registry';
import { CarrierAdapter } from '../../src/carriers/types';
import { CoreOrder, OrderSource } from '../../src/clients/coreApi';
import { LabelDetails, NewShipment, ShipmentRepository } from '../../src/db/repository';
import { Envelope, newEnvelope } from '../../src/events/envelope';
import { ShipmentService } from '../../src/shipments/service';
import { Shipment, ShipmentStatus } from '../../src/types';
import { CUSTOMER_A, address, shipment } from '../helpers/fixtures';

/** The parts of ShipmentRepository that order.confirmed and the label purchase use, in memory. */
class MemoryRepo {
  shipments = new Map<string, Shipment>();
  processed = new Set<string>();
  outbox: Envelope<Record<string, unknown>>[] = [];

  async tx<T>(fn: (db: unknown) => Promise<T>): Promise<T> {
    return fn(null);
  }
  async isProcessed(eventId: string) {
    return this.processed.has(eventId);
  }
  async markProcessed(eventId: string) {
    if (this.processed.has(eventId)) return false;
    this.processed.add(eventId);
    return true;
  }
  async getByOrderId(orderId: string) {
    return [...this.shipments.values()].find((s) => s.orderId === orderId) ?? null;
  }
  async getShipment(id: string) {
    return this.shipments.get(id) ?? null;
  }
  async lockShipment(_db: unknown, id: string) {
    return this.getShipment(id);
  }
  async insertPending(_db: unknown, s: NewShipment) {
    if (await this.getByOrderId(s.orderId)) return null;
    const row = shipment({
      ...s,
      status: 'pending',
      carrier: null,
      service: null,
      trackingNumber: null,
      trackingUrl: null,
      carrierLabelId: null,
      costCents: null,
      currency: null,
      carrierStatus: null,
    });
    this.shipments.set(row.id, row);
    return row;
  }
  async setReservation(_db: unknown, id: string, reservationId: string, warehouseCode: string | null) {
    this.patch(id, { reservationId, warehouseCode });
  }
  async setLabelCreated(_db: unknown, id: string, label: LabelDetails) {
    if (this.shipments.get(id)?.status !== 'pending') return false;
    this.patch(id, { ...label, status: 'label_created', carrierStatus: 'label_created' });
    return true;
  }
  async setStatus(_db: unknown, id: string, from: ShipmentStatus, to: ShipmentStatus) {
    if (this.shipments.get(id)?.status !== from) return false;
    this.patch(id, { status: to });
    return true;
  }
  async insertLabel() {}
  async addTrackingEvent() {}
  async listTrackingEvents() {
    return [];
  }
  async enqueueEvent(_db: unknown, envelope: Envelope<Record<string, unknown>>) {
    this.outbox.push(envelope);
  }
  patch(id: string, fields: Partial<Shipment>) {
    this.shipments.set(id, { ...this.shipments.get(id)!, ...fields });
  }
}

class FakeOrders implements OrderSource {
  orders = new Map<string, CoreOrder>();
  down = false;
  async getOrder(orderId: string) {
    if (this.down) throw new Error('connect ECONNREFUSED');
    return this.orders.get(orderId) ?? null;
  }
}

const carrier: CarrierAdapter = {
  name: 'fake',
  carriers: () => [{ code: 'velo', name: 'Velo', services: [{ code: 'economy', name: 'Economy', serviceLevel: 'standard' }] }],
  getRates: async () => [{ adapter: 'fake', carrier: 'velo', service: 'economy', amountCents: 795, currency: 'EUR', estimatedDays: 5 }],
  purchaseLabel: async () => ({
    labelId: 'lbl_1',
    trackingNumber: 'VL123',
    trackingUrl: null,
    labelZpl: null,
    amountCents: 795,
    currency: 'EUR',
  }),
  getTracking: async (trackingNumber) => ({ trackingNumber, status: 'label_created', events: [] }),
  voidLabel: async () => undefined,
};

describe('order.confirmed and reservations', () => {
  let repo: MemoryRepo;
  let orders: FakeOrders;
  let service: ShipmentService;

  beforeEach(() => {
    repo = new MemoryRepo();
    orders = new FakeOrders();
    service = new ShipmentService({
      repo: repo as unknown as ShipmentRepository,
      carriers: new CarrierRegistry([carrier]),
      orders,
      skus: { getSkus: async () => [] },
      log: pino({ level: 'silent' }),
      options: { labelRetrySeconds: 0, labelMaxAttempts: 5, defaultOriginCountry: 'NL', fallbackUnitWeightGrams: 500 },
    });
  });

  function confirmed(orderId: string, reservationId: string, warehouseCode = 'AMS1'): Envelope {
    return newEnvelope('order.confirmed', {
      order_id: orderId,
      order_number: 'PO-000042',
      customer_id: CUSTOMER_A,
      reservation_id: reservationId,
      warehouse_code: warehouseCode,
      lines: [{ sku: 'MUG-01', quantity: 2 }],
      ship_to: address(),
      service_level: 'standard',
    }) as Envelope;
  }

  function coreOrder(orderId: string, overrides: Partial<CoreOrder> = {}) {
    orders.orders.set(orderId, {
      id: orderId,
      order_number: 'PO-000042',
      customer_id: CUSTOMER_A,
      status: 'confirmed',
      lines: [{ sku: 'MUG-01', quantity: 2 }],
      ship_to: address(),
      service_level: 'standard',
      ...overrides,
    });
  }

  const created = () => repo.outbox.filter((e) => e.type === 'shipment.created');
  const stored = async (orderId: string) => (await repo.getByOrderId(orderId))!;

  it("announces core-api's reservation when the event's is stale", async () => {
    const orderId = randomUUID();
    coreOrder(orderId, { reservation_id: 'res-2', warehouse_code: 'RTM1' });
    await service.handleOrderConfirmed(confirmed(orderId, 'res-1'));

    expect(await stored(orderId)).toMatchObject({ status: 'label_created', reservationId: 'res-2', warehouseCode: 'RTM1' });
    expect(created()).toHaveLength(1);
    expect(created()[0].data).toMatchObject({ reservation_id: 'res-2', warehouse_code: 'RTM1' });

    // the confirmation that belongs to res-2 changes nothing
    await service.handleOrderConfirmed(confirmed(orderId, 'res-2', 'RTM1'));
    expect(created()).toHaveLength(1);
  });

  it('uses the event when core-api is down', async () => {
    const orderId = randomUUID();
    orders.down = true;
    await service.handleOrderConfirmed(confirmed(orderId, 'res-1'));
    expect(created()[0].data).toMatchObject({ reservation_id: 'res-1', warehouse_code: 'AMS1' });
  });

  it('announces a labelled shipment again when the order is confirmed with a new reservation', async () => {
    const orderId = randomUUID();
    coreOrder(orderId, { reservation_id: 'res-1', warehouse_code: 'AMS1' });
    await service.handleOrderConfirmed(confirmed(orderId, 'res-1'));

    coreOrder(orderId, { reservation_id: 'res-2', warehouse_code: 'RTM1' });
    const second = confirmed(orderId, 'res-2', 'RTM1');
    await service.handleOrderConfirmed(second);
    await service.handleOrderConfirmed(second); // redelivery

    const s = await stored(orderId);
    expect(s).toMatchObject({ status: 'label_created', reservationId: 'res-2', warehouseCode: 'RTM1' });
    expect(repo.shipments.size).toBe(1);
    expect(created()).toHaveLength(2);
    expect(created()[1].id).not.toBe(created()[0].id);
    expect(created()[1].data).toEqual({
      shipment_id: s.id,
      order_id: orderId,
      customer_id: CUSTOMER_A,
      reservation_id: 'res-2',
      warehouse_code: 'RTM1',
      carrier: 'velo',
      service: 'economy',
      tracking_number: 'VL123',
      cost_cents: 795,
      currency: 'EUR',
    });
  });

  it('publishes nothing when the reservation is unchanged', async () => {
    const orderId = randomUUID();
    coreOrder(orderId, { reservation_id: 'res-1', warehouse_code: 'AMS1' });
    await service.handleOrderConfirmed(confirmed(orderId, 'res-1'));
    await service.handleOrderConfirmed(confirmed(orderId, 'res-1'));
    expect(created()).toHaveLength(1);
    expect((await stored(orderId)).reservationId).toBe('res-1');
  });

  it("keeps core-api's reservation when a stale event arrives last", async () => {
    const orderId = randomUUID();
    coreOrder(orderId, { reservation_id: 'res-2', warehouse_code: 'AMS1' });
    await service.handleOrderConfirmed(confirmed(orderId, 'res-2'));
    await service.handleOrderConfirmed(confirmed(orderId, 'res-1'));
    expect(created()).toHaveLength(1);
    expect((await stored(orderId)).reservationId).toBe('res-2');
  });

  it('leaves a shipment alone once it is ready for pickup', async () => {
    const orderId = randomUUID();
    coreOrder(orderId, { reservation_id: 'res-1', warehouse_code: 'AMS1' });
    await service.handleOrderConfirmed(confirmed(orderId, 'res-1'));
    const s = await stored(orderId);
    repo.patch(s.id, { status: 'ready_for_pickup', reservationCommittedAt: new Date() });

    coreOrder(orderId, { reservation_id: 'res-2', warehouse_code: 'RTM1' });
    await service.handleOrderConfirmed(confirmed(orderId, 'res-2', 'RTM1'));
    expect(created()).toHaveLength(1);
    expect(await stored(orderId)).toMatchObject({ status: 'ready_for_pickup', reservationId: 'res-1', warehouseCode: 'AMS1' });
  });

  it('only updates a shipment that is still waiting for its label', async () => {
    const orderId = randomUUID();
    coreOrder(orderId, { reservation_id: 'res-1', warehouse_code: 'AMS1' });
    await service.handleOrderConfirmed(confirmed(orderId, 'res-1'));
    const s = await stored(orderId);
    repo.patch(s.id, { status: 'pending' });
    repo.outbox = [];

    coreOrder(orderId, { reservation_id: 'res-2', warehouse_code: 'RTM1' });
    await service.handleOrderConfirmed(confirmed(orderId, 'res-2', 'RTM1'));
    expect(created()).toHaveLength(0);
    expect(await stored(orderId)).toMatchObject({ status: 'pending', reservationId: 'res-2', warehouseCode: 'RTM1' });
  });

  it('does not create a shipment for an order on hold', async () => {
    const orderId = randomUUID();
    coreOrder(orderId, { status: 'on_hold', reservation_id: null, warehouse_code: null });
    const stale = confirmed(orderId, 'res-1');
    await service.handleOrderConfirmed(stale);
    expect(await repo.getByOrderId(orderId)).toBeNull();
    expect(repo.outbox).toEqual([]);
    expect(await repo.isProcessed(stale.id)).toBe(true);

    // the confirmation that follows the new reservation creates it
    coreOrder(orderId, { reservation_id: 'res-2', warehouse_code: 'AMS1' });
    await service.handleOrderConfirmed(confirmed(orderId, 'res-2'));
    expect(created()).toHaveLength(1);
    expect(created()[0].data).toMatchObject({ reservation_id: 'res-2' });
  });
});
