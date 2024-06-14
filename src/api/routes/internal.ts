import { FastifyPluginAsync } from 'fastify';
import { requireService } from '../../auth/hooks';
import { CarrierError } from '../../carriers/types';
import { toShipmentDto } from '../../shipments/dto';
import { isServiceLevel } from '../../types';
import { ApiDeps } from '../app';
import { ApiError } from '../errors';
import { isUuid } from '../pagination';

interface QuoteBody {
  customer_id?: string;
  ship_to?: { country?: string; postal_code?: string };
  service_level?: string;
  weight_grams?: number;
}

const DEFAULT_QUOTE_WEIGHT_GRAMS = 500;

/**
 * Service-to-service API. Query and body fields are snake_case like the rest
 * of the platform; shipments are returned in the same camelCase shape as /v1.
 */
export function internalRoutes(deps: ApiDeps): FastifyPluginAsync {
  return async (app) => {
    app.addHook('onRequest', requireService(deps.serviceAuthSecret));

    app.get<{ Querystring: { order_id?: string } }>('/shipments', async (request) => {
      const orderId = request.query.order_id;
      if (!orderId) throw new ApiError(400, 'invalid_parameter', 'order_id is required');
      if (!isUuid(orderId)) throw new ApiError(400, 'invalid_parameter', 'order_id must be a UUID');
      const shipments = await deps.shipments.listByOrder(orderId);
      return { items: shipments.map(toShipmentDto) };
    });

    app.post<{ Body: QuoteBody | null }>('/rates/quote', async (request) => {
      const body = request.body ?? {};
      const country = body.ship_to?.country;
      if (typeof country !== 'string' || country.trim().length !== 2) {
        throw new ApiError(422, 'invalid_address', 'ship_to.country must be an ISO-2 country code');
      }
      const serviceLevel = body.service_level ?? 'standard';
      if (!isServiceLevel(serviceLevel)) {
        throw new ApiError(422, 'invalid_service_level', `unknown service_level "${String(body.service_level)}"`);
      }
      let weightGrams = DEFAULT_QUOTE_WEIGHT_GRAMS;
      if (body.weight_grams !== undefined && body.weight_grams !== null) {
        weightGrams = Number(body.weight_grams);
        if (!Number.isFinite(weightGrams) || weightGrams <= 0) {
          throw new ApiError(422, 'invalid_weight', 'weight_grams must be a positive number');
        }
      }

      let rate;
      try {
        rate = await deps.quote({
          shipTo: { country: country.trim(), postal_code: body.ship_to?.postal_code },
          serviceLevel,
          weightGrams: Math.round(weightGrams),
        });
      } catch (err) {
        if (err instanceof CarrierError) {
          request.log.warn({ err: err.message, code: err.code }, 'rate quote failed');
          throw new ApiError(502, 'carrier_unavailable', 'could not get rates from any carrier');
        }
        throw err;
      }
      if (!rate) throw new ApiError(422, 'no_rates', 'no carrier offers this service level for the destination');
      return {
        carrier: rate.carrier,
        service: rate.service,
        amount_cents: rate.amountCents,
        currency: rate.currency,
        estimated_days: rate.estimatedDays,
      };
    });
  };
}
