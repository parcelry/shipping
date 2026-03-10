import { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SandboxConfig } from '../../src/config';
import { buildSandboxApp } from '../../src/sandbox/app';
import { quoteRates, zoneFor } from '../../src/sandbox/rates';
import { address } from '../helpers/fixtures';

const config: SandboxConfig = {
  logLevel: 'silent',
  port: 0,
  apiKey: 'sandbox-key',
  pickupSeconds: 15,
  transitSeconds: 45,
  deliverySeconds: 120,
  labelFailureRate: 0,
  trackingUrlBase: 'http://carrier-sandbox:3900/track',
};

const headers = { 'x-carrier-key': 'sandbox-key' };

describe('carrier-sandbox', () => {
  let clock: Date;
  let app: FastifyInstance;
  const advance = (seconds: number) => {
    clock = new Date(clock.getTime() + seconds * 1000);
  };
  const build = (overrides: Partial<SandboxConfig> = {}, random?: () => number) =>
    buildSandboxApp({ config: { ...config, ...overrides }, now: () => clock, random });

  beforeEach(() => {
    clock = new Date('2026-09-14T08:00:00Z');
    app = build();
  });
  afterEach(async () => {
    await app.close();
  });

  const buyLabel = async (target: FastifyInstance = app) => {
    const res = await target.inject({
      method: 'POST',
      url: '/labels',
      headers,
      payload: { carrier: 'northwind', service: 'ground', reference: 'PO-000123', ship_to: address(), weight_grams: 1200 },
    });
    expect(res.statusCode).toBe(201);
    return res.json();
  };

  it('answers health checks without a key', async () => {
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('requires the carrier key', async () => {
    const res = await app.inject({ method: 'POST', url: '/rates', payload: {} });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('invalid_api_key');
    const wrong = await app.inject({ method: 'GET', url: '/tracking/NW1', headers: { 'x-carrier-key': 'nope' } });
    expect(wrong.statusCode).toBe(401);
  });

  it('quotes at least northwind and velo', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/rates',
      headers,
      payload: { from_country: 'NL', to_country: 'DE', to_postal_code: '10115', weight_grams: 1200, service_level: 'standard' },
    });
    expect(res.statusCode).toBe(200);
    const { rates } = res.json();
    expect(new Set(rates.map((r: { carrier: string }) => r.carrier))).toEqual(new Set(['northwind', 'velo']));
    for (const r of rates) {
      expect(r).toEqual({
        carrier: expect.any(String),
        service: expect.any(String),
        amount_cents: expect.any(Number),
        currency: 'EUR',
        estimated_days: expect.any(Number),
      });
    }
  });

  it('only offers fast services for express', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/rates',
      headers,
      payload: { from_country: 'NL', to_country: 'NL', to_postal_code: '1015', weight_grams: 500, service_level: 'express' },
    });
    expect(res.json().rates.map((r: { service: string }) => r.service).sort()).toEqual(['express', 'priority']);
  });

  it('validates rate requests', async () => {
    const res = await app.inject({ method: 'POST', url: '/rates', headers, payload: { to_country: 'NL', weight_grams: 0 } });
    expect(res.statusCode).toBe(422);
    const heavy = await app.inject({ method: 'POST', url: '/rates', headers, payload: { to_country: 'NL', weight_grams: 31_000 } });
    expect(heavy.json().error.code).toBe('overweight');
  });

  it('sells a label with a ZPL document', async () => {
    const label = await buyLabel();
    expect(label.label_id).toBe(`lbl_${label.tracking_number}`);
    expect(label.tracking_url).toBe(`http://carrier-sandbox:3900/track/${label.tracking_number}`);
    expect(label.label_zpl).toContain('^XA');
    expect(label.label_zpl).toContain(label.tracking_number);
    expect(label.amount_cents).toBeGreaterThan(0);
    expect(label.currency).toBe('EUR');
  });

  it('rejects labels for unknown services and bad addresses', async () => {
    const unknown = await app.inject({
      method: 'POST',
      url: '/labels',
      headers,
      payload: { carrier: 'northwind', service: 'teleport', ship_to: address(), weight_grams: 100 },
    });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json().error.code).toBe('unknown_service');
    const bad = await app.inject({
      method: 'POST',
      url: '/labels',
      headers,
      payload: { carrier: 'velo', service: 'economy', ship_to: { country: 'NL' }, weight_grams: 100 },
    });
    expect(bad.json().error.code).toBe('invalid_address');
  });

  it('can be told to fail label purchases', async () => {
    await app.close();
    app = build({ labelFailureRate: 1 }, () => 0.5);
    const res = await app.inject({
      method: 'POST',
      url: '/labels',
      headers,
      payload: { carrier: 'velo', service: 'economy', ship_to: address(), weight_grams: 100 },
    });
    expect(res.statusCode).toBe(503);
  });

  it('walks a parcel through its lifecycle', async () => {
    const { tracking_number: tn } = await buyLabel();
    const status = async () => (await app.inject({ method: 'GET', url: `/tracking/${tn}`, headers })).json();

    expect((await status()).status).toBe('label_created');
    advance(15);
    expect((await status()).status).toBe('picked_up');
    advance(30);
    expect((await status()).status).toBe('in_transit');
    advance(75);
    const done = await status();
    expect(done.status).toBe('delivered');
    expect(done.tracking_number).toBe(tn);
    expect(done.events.map((e: { status: string }) => e.status)).toEqual(['label_created', 'picked_up', 'in_transit', 'delivered']);
    expect(done.events[3]).toMatchObject({ description: 'Delivered', location: 'Amsterdam, NL' });
  });

  it('still answers tracking after a restart', async () => {
    const { tracking_number: tn } = await buyLabel();
    advance(50);
    await app.close();
    app = build(); // fresh process, nothing in memory
    const res = await app.inject({ method: 'GET', url: `/tracking/${tn}`, headers });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('in_transit');
    expect(res.json().events).toHaveLength(3);
  });

  it('404s for tracking numbers it never issued', async () => {
    const res = await app.inject({ method: 'GET', url: '/tracking/1Z999AA10123456784', headers });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('not_found');
  });

  it('voids a label before pickup, idempotently', async () => {
    const label = await buyLabel();
    advance(5);
    const res = await app.inject({ method: 'DELETE', url: `/labels/${label.label_id}`, headers });
    expect(res.statusCode).toBe(204);
    const again = await app.inject({ method: 'DELETE', url: `/labels/${label.label_id}`, headers });
    expect(again.statusCode).toBe(204);
    advance(500);
    const tracking = (await app.inject({ method: 'GET', url: `/tracking/${label.tracking_number}`, headers })).json();
    expect(tracking.status).toBe('voided');
  });

  it('refuses to void once the parcel is picked up', async () => {
    const label = await buyLabel();
    advance(20);
    const res = await app.inject({ method: 'DELETE', url: `/labels/${label.label_id}`, headers });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('already_picked_up');
    const missing = await app.inject({ method: 'DELETE', url: '/labels/lbl_nope', headers });
    expect(missing.statusCode).toBe(404);
  });

  it('serves a plain tracking page', async () => {
    const { tracking_number: tn } = await buyLabel();
    advance(20);
    const res = await app.inject({ method: 'GET', url: `/track/${tn}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.body).toContain('Picked up by carrier');
  });
});

describe('sandbox rates', () => {
  it('classifies lanes', () => {
    expect(zoneFor('NL', 'nl')).toBe('domestic');
    expect(zoneFor('NL', 'DE')).toBe('eu');
    expect(zoneFor('NL', 'US')).toBe('world');
  });

  it('charges every started kilogram after the first', () => {
    const price = (grams: number) =>
      quoteRates({ from_country: 'NL', to_country: 'NL', to_postal_code: '', weight_grams: grams, service_level: 'standard' }).find(
        (r) => r.carrier === 'northwind' && r.service === 'ground',
      )!.amount_cents;
    expect(price(400)).toBe(495);
    expect(price(1000)).toBe(495);
    expect(price(1001)).toBe(495 + 85);
    expect(price(3500)).toBe(495 + 3 * 85);
  });
});
