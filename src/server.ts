import { buildApp } from './api/app';
import { buildCarrierRegistry } from './carriers/registry';
import { CoreApiClient } from './clients/coreApi';
import { InventoryClient } from './clients/inventory';
import { loadConfig } from './config';
import { createPool } from './db/pool';
import { ShipmentRepository } from './db/repository';
import { createLogger } from './logger';
import { ShipmentService } from './shipments/service';

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger('shipping-api', config.logLevel);
  const pool = createPool(config.databaseUrl, 'shipping-api');
  pool.on('error', (err) => log.error({ err: err.message }, 'idle postgres client error'));

  const repo = new ShipmentRepository(pool);
  const carriers = buildCarrierRegistry(config, log);
  const service = new ShipmentService({
    repo,
    carriers,
    orders: new CoreApiClient(config.coreApiUrl, config.serviceAuthSecret, config.httpTimeoutMs),
    skus: new InventoryClient(config.inventoryUrl, config.serviceAuthSecret, config.httpTimeoutMs),
    log,
    options: config,
  });

  const app = buildApp({
    jwtSecret: config.jwtSecret,
    serviceAuthSecret: config.serviceAuthSecret,
    shipments: repo,
    voidShipment: (id, reason) => service.voidShipment(id, reason),
    listCarriers: () => carriers.list(),
    quote: (req) => service.quote(req),
    ready: () => repo.ping(),
    logger: { name: 'shipping-api', level: config.logLevel },
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'shutting down');
    const force = setTimeout(() => {
      log.error('shutdown timed out, exiting');
      process.exit(1);
    }, 15_000);
    force.unref();
    try {
      await app.close();
      await pool.end();
      process.exit(0);
    } catch (err) {
      log.error({ err: (err as Error).message }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: '0.0.0.0', port: config.port });
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
