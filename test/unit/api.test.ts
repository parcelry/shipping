import { randomUUID } from 'crypto';
import { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/api/app';
import { CarrierError, Rate } from '../../src/carriers/types';
import { ShipmentFilter, ShipmentReader } from '../../src/db/repository';
import { NotVoidableError } from '../../src/shipments/service';
import { Label, Shipment, TrackingEvent } from '../../src/types';
import { CUSTOMER_A, CUSTOMER_B, JWT_SECRET, SERVICE_AUTH_SECRET, serviceToken, shipment, staffToken, userToken } from '../helpers/fixtures';

class FakeShipments implements ShipmentReader {
  shipments: Shipment[] = [];
  labels = new Map<string, Label>();
  tracking = new Map<string, TrackingEvent[]>();
  lastFilter: ShipmentFilter | null = null;

  async listShipments(filter: ShipmentFilter) {
    this.lastFilter = filter;
    const all = this.shipments.filter(
      (s) =>
        (!filter.customerId || s.customerId === filter.customerId) &&
        (!filter.status || s.status === filter.status) &&
        (!filter.orderId || s.orderId === filter.orderId),
    );
    return { items: all.slice(filter.offset, filter.offset + filter.limit), total: all.length };
  }
  async getShipment(id: string) {
    return this.shipments.find((s) => s.id === id) ?? null;
  }
  async listByOrder(orderId: string) {
    return this.shipments.filter((s) => s.orderId === orderId);
  }
  async getLabel(shipmentId: string) {
    return this.labels.get(shipmentId) ?? null;
  }
  async listTrackingEvents(shipmentId: string) {
    return this.tracking.get(shipmentId) ?? [];
  }
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe('shipping API', () => {
  let app: FastifyInstance;
  let fake: FakeShipments;
  let mine: Shipment;
  let theirs: Shipment;
  const voidShipment = vi.fn<[string, string], Promise<Shipment | null>>();
  const quote = vi.fn<[unknown], Promise<Rate | null>>();
  const ready = vi.fn<[], Promise<void>>();

  beforeEach(() => {
    fake = new FakeShipments();
    mine = shipment({ customerId: CUSTOMER_A, status: 'shipped', shippedAt: new Date('2026-03-02T10:00:00Z') });
    theirs = shipment({ customerId: CUSTOMER_B, status: 'label_created' });
    fake.shipments = [mine, theirs];
    voidShipment.mockReset();
    quote.mockReset();
    ready.mockReset().mockResolvedValue(undefined);
    app = buildApp({
      jwtSecret: JWT_SECRET,
      serviceAuthSecret: SERVICE_AUTH_SECRET,
      shipments: fake,
      voidShipment,
      listCarriers: () => [
        { code: 'northwind', name: 'Northwind Parcel', services: [{ code: 'ground', name: 'Northwind Ground', serviceLevel: 'standard' }] },
      ],
      quote,
      ready,
    });
  });
  afterEach(async () => {
    await app.close();
  });

  describe('health', () => {
    it('GET /healthz needs no auth and no dependencies', async () => {
      ready.mockRejectedValue(new Error('db down'));
      const res = await app.inject({ method: 'GET', url: '/healthz' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: 'ok' });
    });

    it('GET /readyz reflects dependency state', async () => {
      expect((await app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);
      ready.mockRejectedValue(new Error('db down'));
      const res = await app.inject({ method: 'GET', url: '/readyz' });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe('not_ready');
    });
  });

  describe('errors', () => {
    it('uses the platform error shape for unknown routes', async () => {
      const res = await app.inject({ method: 'GET', url: '/nope' });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: { code: 'not_found', message: expect.any(String) } });
    });

    it('uses the platform error shape for malformed JSON', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/rates/quote',
        headers: { ...bearer(serviceToken()), 'content-type': 'application/json' },
        payload: '{"ship_to": ',
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('bad_request');
    });

    it('hides internals on unexpected errors', async () => {
      fake.getShipment = async () => {
        throw new Error('connection terminated unexpectedly');
      };
      const res = await app.inject({ method: 'GET', url: `/v1/shipments/${mine.id}`, headers: bearer(staffToken()) });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: { code: 'internal_error', message: 'internal server error' } });
    });
  });

  describe('GET /v1/shipments', () => {
    it('requires a user token', async () => {
      const res = await app.inject({ method: 'GET', url: '/v1/shipments' });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('unauthorized');
      const bad = await app.inject({ method: 'GET', url: '/v1/shipments', headers: bearer(userToken({}, 'wrong')) });
      expect(bad.statusCode).toBe(401);
    });

    it('does not accept service tokens', async () => {
      const res = await app.inject({ method: 'GET', url: '/v1/shipments', headers: bearer(serviceToken()) });
      expect(res.statusCode).toBe(401);
    });

    it('scopes merchants to their customer', async () => {
      const res = await app.inject({ method: 'GET', url: '/v1/shipments', headers: bearer(userToken()) });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.total).toBe(1);
      expect(body.items.map((s: { id: string }) => s.id)).toEqual([mine.id]);
      expect(fake.lastFilter).toMatchObject({ customerId: CUSTOMER_A, limit: 50, offset: 0 });
    });

    it('shows staff everything', async () => {
      const res = await app.inject({ method: 'GET', url: '/v1/shipments', headers: bearer(staffToken()) });
      expect(res.json().total).toBe(2);
      expect(fake.lastFilter?.customerId).toBeNull();
    });

    it('returns camelCase shipments', async () => {
      const res = await app.inject({ method: 'GET', url: '/v1/shipments', headers: bearer(userToken()) });
      expect(res.json().items[0]).toEqual({
        id: mine.id,
        orderId: mine.orderId,
        orderNumber: 'PO-000123',
        customerId: CUSTOMER_A,
        status: 'shipped',
        carrier: 'northwind',
        service: 'ground',
        trackingNumber: mine.trackingNumber,
        trackingUrl: mine.trackingUrl,
        costCents: 495,
        currency: 'EUR',
        weightGrams: 1200,
        warehouseCode: 'AMS1',
        shipTo: {
          name: 'Jo Bloggs',
          company: null,
          line1: 'Keizersgracht 1',
          line2: null,
          city: 'Amsterdam',
          region: 'NH',
          postalCode: '1015 CJ',
          country: 'NL',
          phone: null,
          email: 'jo@customer.example',
        },
        createdAt: '2026-03-02T09:00:00.000Z',
        shippedAt: '2026-03-02T10:00:00.000Z',
        deliveredAt: null,
      });
    });

    it('filters by status and orderId', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/v1/shipments?status=label_created&orderId=${theirs.orderId}`,
        headers: bearer(staffToken()),
      });
      expect(res.json().items.map((s: { id: string }) => s.id)).toEqual([theirs.id]);
    });

    it('validates filters', async () => {
      const status = await app.inject({ method: 'GET', url: '/v1/shipments?status=lost', headers: bearer(staffToken()) });
      expect(status.statusCode).toBe(400);
      expect(status.json().error.code).toBe('invalid_parameter');
      const order = await app.inject({ method: 'GET', url: '/v1/shipments?orderId=42', headers: bearer(staffToken()) });
      expect(order.statusCode).toBe(400);
      const limit = await app.inject({ method: 'GET', url: '/v1/shipments?limit=abc', headers: bearer(staffToken()) });
      expect(limit.statusCode).toBe(400);
    });

    it('caps the page size', async () => {
      await app.inject({ method: 'GET', url: '/v1/shipments?limit=5000&offset=20', headers: bearer(staffToken()) });
      expect(fake.lastFilter).toMatchObject({ limit: 200, offset: 20 });
    });
  });

  describe('GET /v1/shipments/:id', () => {
    it('returns the shipment', async () => {
      const res = await app.inject({ method: 'GET', url: `/v1/shipments/${mine.id}`, headers: bearer(userToken()) });
      expect(res.statusCode).toBe(200);
      expect(res.json().id).toBe(mine.id);
    });

    it("404s for another tenant's shipment", async () => {
      const res = await app.inject({ method: 'GET', url: `/v1/shipments/${theirs.id}`, headers: bearer(userToken()) });
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe('shipment_not_found');
    });

    it('404s for unknown and malformed ids', async () => {
      const unknown = await app.inject({ method: 'GET', url: `/v1/shipments/${randomUUID()}`, headers: bearer(staffToken()) });
      expect(unknown.statusCode).toBe(404);
      const malformed = await app.inject({ method: 'GET', url: '/v1/shipments/not-a-uuid', headers: bearer(staffToken()) });
      expect(malformed.statusCode).toBe(404);
    });
  });

  describe('GET /v1/shipments/:id/label', () => {
    it('returns the ZPL as text/plain', async () => {
      fake.labels.set(mine.id, { shipmentId: mine.id, format: 'zpl', content: '^XA^FDhello^FS^XZ\n', createdAt: new Date() });
      const res = await app.inject({ method: 'GET', url: `/v1/shipments/${mine.id}/label`, headers: bearer(userToken()) });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/plain');
      expect(res.body).toBe('^XA^FDhello^FS^XZ\n');
    });

    it('404s when there is no label yet', async () => {
      const res = await app.inject({ method: 'GET', url: `/v1/shipments/${mine.id}/label`, headers: bearer(userToken()) });
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe('label_not_found');
    });

    it('does not leak labels across tenants', async () => {
      fake.labels.set(theirs.id, { shipmentId: theirs.id, format: 'zpl', content: '^XA^XZ', createdAt: new Date() });
      const res = await app.inject({ method: 'GET', url: `/v1/shipments/${theirs.id}/label`, headers: bearer(userToken()) });
      expect(res.statusCode).toBe(404);
    });
  });

  describe('GET /v1/shipments/:id/tracking', () => {
    it('returns stored tracking events', async () => {
      fake.tracking.set(mine.id, [
        { status: 'label_created', description: 'Shipping label created', location: null, occurredAt: new Date('2026-03-02T09:00:00Z') },
        { status: 'picked_up', description: 'Picked up by carrier', location: 'Origin facility', occurredAt: new Date('2026-03-02T10:00:00Z') },
      ]);
      const res = await app.inject({ method: 'GET', url: `/v1/shipments/${mine.id}/tracking`, headers: bearer(userToken()) });
      expect(res.json()).toEqual({
        items: [
          { status: 'label_created', description: 'Shipping label created', location: null, occurredAt: '2026-03-02T09:00:00.000Z' },
          { status: 'picked_up', description: 'Picked up by carrier', location: 'Origin facility', occurredAt: '2026-03-02T10:00:00.000Z' },
        ],
      });
    });
  });

  describe('POST /v1/shipments/:id/void', () => {
    it('is staff only', async () => {
      const res = await app.inject({ method: 'POST', url: `/v1/shipments/${mine.id}/void`, headers: bearer(userToken()) });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('forbidden');
      expect(voidShipment).not.toHaveBeenCalled();
    });

    it('voids and returns the shipment', async () => {
      voidShipment.mockResolvedValue({ ...theirs, status: 'voided' });
      const res = await app.inject({
        method: 'POST',
        url: `/v1/shipments/${theirs.id}/void`,
        headers: bearer(staffToken()),
        payload: { reason: 'damaged in warehouse' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe('voided');
      expect(voidShipment).toHaveBeenCalledWith(theirs.id, 'damaged in warehouse');
    });

    it('works without a body', async () => {
      voidShipment.mockResolvedValue({ ...theirs, status: 'voided' });
      const res = await app.inject({ method: 'POST', url: `/v1/shipments/${theirs.id}/void`, headers: bearer(staffToken()) });
      expect(res.statusCode).toBe(200);
      expect(voidShipment).toHaveBeenCalledWith(theirs.id, 'voided_by_staff');
    });

    it('409s once the parcel has shipped', async () => {
      voidShipment.mockRejectedValue(new NotVoidableError('shipped'));
      const res = await app.inject({ method: 'POST', url: `/v1/shipments/${mine.id}/void`, headers: bearer(staffToken()) });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('not_voidable');
    });
  });

  describe('GET /v1/carriers', () => {
    it('lists enabled carriers with services', async () => {
      const res = await app.inject({ method: 'GET', url: '/v1/carriers', headers: bearer(userToken()) });
      expect(res.json()).toEqual({
        items: [{ code: 'northwind', name: 'Northwind Parcel', services: [{ code: 'ground', name: 'Northwind Ground', serviceLevel: 'standard' }] }],
        total: 1,
      });
    });
  });

  describe('/internal', () => {
    it('rejects user tokens and missing tokens', async () => {
      const user = await app.inject({ method: 'GET', url: `/internal/shipments?order_id=${mine.orderId}`, headers: bearer(staffToken()) });
      expect(user.statusCode).toBe(401);
      const none = await app.inject({ method: 'GET', url: `/internal/shipments?order_id=${mine.orderId}` });
      expect(none.statusCode).toBe(401);
    });

    it('rejects service tokens for another audience or scope', async () => {
      const aud = await app.inject({
        method: 'GET',
        url: `/internal/shipments?order_id=${mine.orderId}`,
        headers: bearer(serviceToken({ aud: 'inventory' })),
      });
      expect(aud.statusCode).toBe(401);
      const scope = await app.inject({
        method: 'GET',
        url: `/internal/shipments?order_id=${mine.orderId}`,
        headers: bearer(serviceToken({ scope: 'other' })),
      });
      expect(scope.statusCode).toBe(403);
    });

    it('does not accept the legacy static token header', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/internal/shipments?order_id=${mine.orderId}`,
        headers: { 'x-internal-token': 'whatever' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('GET /internal/shipments returns camelCase shipments for an order', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/internal/shipments?order_id=${mine.orderId}`,
        headers: bearer(serviceToken()),
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.items).toHaveLength(1);
      expect(body.items[0]).toMatchObject({ id: mine.id, orderId: mine.orderId, trackingNumber: mine.trackingNumber });
    });

    it('GET /internal/shipments needs a valid order_id', async () => {
      const missing = await app.inject({ method: 'GET', url: '/internal/shipments', headers: bearer(serviceToken()) });
      expect(missing.statusCode).toBe(400);
      const junk = await app.inject({ method: 'GET', url: '/internal/shipments?order_id=1', headers: bearer(serviceToken()) });
      expect(junk.statusCode).toBe(400);
    });

    it('POST /internal/rates/quote speaks snake_case', async () => {
      quote.mockResolvedValue({ adapter: 'sandbox', carrier: 'velo', service: 'economy', amountCents: 795, currency: 'EUR', estimatedDays: 5 });
      const res = await app.inject({
        method: 'POST',
        url: '/internal/rates/quote',
        headers: bearer(serviceToken()),
        payload: { customer_id: CUSTOMER_A, ship_to: { country: 'de', postal_code: '10115' }, service_level: 'standard', weight_grams: 1200 },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ carrier: 'velo', service: 'economy', amount_cents: 795, currency: 'EUR', estimated_days: 5 });
      expect(quote).toHaveBeenCalledWith({ shipTo: { country: 'de', postal_code: '10115' }, serviceLevel: 'standard', weightGrams: 1200 });
    });

    it('POST /internal/rates/quote validates its input', async () => {
      const noCountry = await app.inject({
        method: 'POST',
        url: '/internal/rates/quote',
        headers: bearer(serviceToken()),
        payload: { ship_to: {}, weight_grams: 100 },
      });
      expect(noCountry.statusCode).toBe(422);
      const level = await app.inject({
        method: 'POST',
        url: '/internal/rates/quote',
        headers: bearer(serviceToken()),
        payload: { ship_to: { country: 'NL' }, service_level: 'overnight', weight_grams: 100 },
      });
      expect(level.json().error.code).toBe('invalid_service_level');
      const weight = await app.inject({
        method: 'POST',
        url: '/internal/rates/quote',
        headers: bearer(serviceToken()),
        payload: { ship_to: { country: 'NL' }, weight_grams: -5 },
      });
      expect(weight.json().error.code).toBe('invalid_weight');
    });

    it('POST /internal/rates/quote maps carrier trouble to 502 and no rates to 422', async () => {
      quote.mockRejectedValue(new CarrierError('sandbox down', 'carrier_unreachable'));
      const down = await app.inject({
        method: 'POST',
        url: '/internal/rates/quote',
        headers: bearer(serviceToken()),
        payload: { ship_to: { country: 'NL' }, weight_grams: 100 },
      });
      expect(down.statusCode).toBe(502);
      expect(down.json().error.code).toBe('carrier_unavailable');

      quote.mockResolvedValue(null);
      const none = await app.inject({
        method: 'POST',
        url: '/internal/rates/quote',
        headers: bearer(serviceToken()),
        payload: { ship_to: { country: 'NL' }, service_level: 'express', weight_grams: 100 },
      });
      expect(none.statusCode).toBe(422);
      expect(none.json().error.code).toBe('no_rates');
    });
  });
});
