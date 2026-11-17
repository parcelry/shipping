import Fastify, { FastifyInstance } from 'fastify';
import { CarrierInfo, Rate } from '../carriers/types';
import { ShipmentReader } from '../db/repository';
import { ServiceLevel, Shipment } from '../types';
import { installErrorHandlers } from './errors';
import { carrierRoutes } from './routes/carriers';
import { healthRoutes } from './routes/health';
import { internalRoutes } from './routes/internal';
import { shipmentRoutes } from './routes/shipments';

export interface QuoteRequest {
  shipTo: { country: string; postal_code?: string };
  serviceLevel: ServiceLevel;
  weightGrams: number;
}

export interface ApiDeps {
  jwtSecret: string;
  serviceAuthSecret: string;
  shipments: ShipmentReader;
  /** resolves to the voided shipment, null if it does not exist; rejects with NotVoidableError */
  voidShipment: (id: string, reason: string) => Promise<Shipment | null>;
  listCarriers: () => CarrierInfo[];
  quote: (req: QuoteRequest) => Promise<Rate | null>;
  /** readiness probe; resolves when dependencies are reachable */
  ready: () => Promise<void>;
  logger?: boolean | object;
}

export function buildApp(deps: ApiDeps): FastifyInstance {
  const app = Fastify({
    logger: deps.logger ?? false,
    disableRequestLogging: false,
    bodyLimit: 256 * 1024,
  });

  installErrorHandlers(app);

  app.register(healthRoutes(deps));
  app.register(shipmentRoutes(deps), { prefix: '/v1' });
  app.register(carrierRoutes(deps), { prefix: '/v1' });
  app.register(internalRoutes(deps), { prefix: '/internal' });

  return app;
}
