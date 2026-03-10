import Fastify, { FastifyInstance } from 'fastify';
import { SandboxConfig } from '../config';
import { renderLabel } from '../legacy/zpl';
import { findProduct, priceFor, quoteRates, zoneFor } from './rates';
import { statusAt, timelineAt } from './timeline';
import { decodeTrackingNumber, encodeTrackingNumber, labelIdFor, trackingNumberForLabel } from './trackingNumber';

interface LabelMemo {
  destination: string | null;
  voidedAt: Date | null;
}

export interface SandboxDeps {
  config: SandboxConfig;
  now?: () => Date;
  random?: () => number;
  logger?: boolean | object;
}

function err(code: string, message: string) {
  return { error: { code, message } };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Simulated external carrier API. Parcels move through their lifecycle on a
 * clock that starts at label purchase; the purchase time is part of the
 * tracking number, so tracking keeps working across restarts. The in-memory
 * memo only adds nicer locations and remembers voids.
 */
export function buildSandboxApp(deps: SandboxDeps): FastifyInstance {
  const { config } = deps;
  const now = deps.now ?? (() => new Date());
  const random = deps.random ?? Math.random;
  const app = Fastify({ logger: deps.logger ?? false });
  const memo = new Map<string, LabelMemo>();

  app.setNotFoundHandler((_req, reply) => {
    reply.status(404).send(err('not_found', 'no such route'));
  });
  app.setErrorHandler((error, request, reply) => {
    const status = error.statusCode && error.statusCode < 500 ? error.statusCode : 500;
    if (status === 500) request.log.error({ err: error }, 'sandbox error');
    reply.status(status).send(err(status === 500 ? 'internal_error' : 'bad_request', error.message));
  });

  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async () => ({ status: 'ok' }));

  // Human-readable tracking page target of tracking_url; no key needed.
  app.get<{ Params: { trackingNumber: string } }>('/track/:trackingNumber', async (request, reply) => {
    const decoded = decodeTrackingNumber(request.params.trackingNumber);
    if (!decoded) return reply.status(404).type('text/plain').send('Unknown tracking number\n');
    const m = memo.get(request.params.trackingNumber.toUpperCase());
    const events = timelineAt(decoded.purchasedAt, now(), config, { destination: m?.destination, voidedAt: m?.voidedAt });
    const lines = events.map((e) => `${e.occurred_at}  ${e.description}${e.location ? ` (${e.location})` : ''}`);
    return reply.type('text/plain').send([`${decoded.carrier} ${request.params.trackingNumber.toUpperCase()}`, ...lines, ''].join('\n'));
  });

  app.register(async (api) => {
    api.addHook('onRequest', async (request, reply) => {
      if (!config.apiKey) return;
      if (request.headers['x-carrier-key'] !== config.apiKey) {
        await reply.status(401).send(err('invalid_api_key', 'missing or invalid X-Carrier-Key'));
      }
    });

    api.post('/rates', async (request, reply) => {
      const body = request.body;
      if (!isObject(body)) return reply.status(400).send(err('invalid_request', 'JSON body required'));
      const weight = Number(body.weight_grams);
      if (typeof body.to_country !== 'string' || body.to_country.length !== 2) {
        return reply.status(422).send(err('invalid_request', 'to_country must be an ISO-2 country code'));
      }
      if (!Number.isFinite(weight) || weight <= 0) {
        return reply.status(422).send(err('invalid_request', 'weight_grams must be a positive number'));
      }
      if (weight > 30_000) {
        return reply.status(422).send(err('overweight', 'parcels over 30 kg are not accepted'));
      }
      const rates = quoteRates({
        from_country: typeof body.from_country === 'string' && body.from_country ? body.from_country : body.to_country,
        to_country: body.to_country,
        to_postal_code: typeof body.to_postal_code === 'string' ? body.to_postal_code : '',
        weight_grams: weight,
        service_level: body.service_level === 'express' ? 'express' : 'standard',
      });
      return { rates };
    });

    api.post('/labels', async (request, reply) => {
      const body = request.body;
      if (!isObject(body)) return reply.status(400).send(err('invalid_request', 'JSON body required'));
      const carrier = String(body.carrier ?? '');
      const service = String(body.service ?? '');
      const product = findProduct(carrier, service);
      if (!product) return reply.status(422).send(err('unknown_service', `no service ${carrier}/${service}`));
      const shipTo = body.ship_to;
      if (!isObject(shipTo) || typeof shipTo.country !== 'string' || !shipTo.line1 || !shipTo.city) {
        return reply.status(422).send(err('invalid_address', 'ship_to needs at least line1, city and country'));
      }
      const weight = Number(body.weight_grams);
      if (!Number.isFinite(weight) || weight <= 0) {
        return reply.status(422).send(err('invalid_request', 'weight_grams must be a positive number'));
      }
      if (config.labelFailureRate > 0 && random() < config.labelFailureRate) {
        return reply.status(503).send(err('carrier_unavailable', 'label service temporarily unavailable'));
      }

      const purchasedAt = now();
      const trackingNumber = encodeTrackingNumber(carrier, purchasedAt);
      const fromCountry = typeof body.from_country === 'string' && body.from_country ? body.from_country : shipTo.country;
      memo.set(trackingNumber, {
        destination: [shipTo.city, shipTo.country].filter(Boolean).join(', '),
        voidedAt: null,
      });

      return reply.status(201).send({
        label_id: labelIdFor(trackingNumber),
        tracking_number: trackingNumber,
        tracking_url: `${config.trackingUrlBase}/${trackingNumber}`,
        label_zpl: renderLabel({
          carrier,
          service,
          trackingNumber,
          reference: typeof body.reference === 'string' ? body.reference : null,
          shipTo,
          weightGrams: weight,
        }),
        amount_cents: priceFor(product, zoneFor(fromCountry, shipTo.country), weight),
        currency: 'EUR',
      });
    });

    api.get<{ Params: { trackingNumber: string } }>('/tracking/:trackingNumber', async (request, reply) => {
      const trackingNumber = request.params.trackingNumber.toUpperCase();
      const decoded = decodeTrackingNumber(trackingNumber);
      if (!decoded || decoded.purchasedAt > new Date(now().getTime() + 60_000)) {
        return reply.status(404).send(err('not_found', 'unknown tracking number'));
      }
      const m = memo.get(trackingNumber);
      const ctx = { destination: m?.destination, voidedAt: m?.voidedAt };
      return {
        tracking_number: trackingNumber,
        carrier: decoded.carrier,
        status: statusAt(decoded.purchasedAt, now(), config, ctx) ?? 'label_created',
        events: timelineAt(decoded.purchasedAt, now(), config, ctx),
      };
    });

    api.delete<{ Params: { labelId: string } }>('/labels/:labelId', async (request, reply) => {
      const trackingNumber = trackingNumberForLabel(request.params.labelId)?.toUpperCase();
      const decoded = trackingNumber ? decodeTrackingNumber(trackingNumber) : null;
      if (!trackingNumber || !decoded) return reply.status(404).send(err('not_found', 'unknown label'));
      const m = memo.get(trackingNumber) ?? { destination: null, voidedAt: null };
      if (!m.voidedAt) {
        const status = statusAt(decoded.purchasedAt, now(), config);
        if (status !== 'label_created') {
          return reply.status(409).send(err('already_picked_up', 'label can no longer be voided'));
        }
        m.voidedAt = now();
        memo.set(trackingNumber, m);
      }
      return reply.status(204).send();
    });
  });

  return app;
}
