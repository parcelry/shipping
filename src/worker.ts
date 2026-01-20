import http from 'http';
import { buildCarrierRegistry } from './carriers/registry';
import { CoreApiClient } from './clients/coreApi';
import { InventoryClient } from './clients/inventory';
import { loadConfig } from './config';
import { createPool } from './db/pool';
import { ShipmentRepository } from './db/repository';
import { connectBroker } from './events/broker';
import { EventConsumer } from './events/consumer';
import { buildHandlers } from './events/handlers';
import { OutboxPublisher } from './events/outbox';
import { cleanup } from './jobs/cleanup';
import { retryLabels } from './jobs/labelRetry';
import { JobRunner } from './jobs/runner';
import { pollTracking } from './jobs/trackingPoller';
import { createLogger, errInfo } from './logger';
import { ShipmentService } from './shipments/service';

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger('shipping-worker', config.logLevel);
  const pool = createPool(config.databaseUrl, 'shipping-worker');
  pool.on('error', (err) => log.error({ err: err.message }, 'idle postgres client error'));

  const repo = new ShipmentRepository(pool);
  await repo.ping();

  let shuttingDown = false;
  const broker = await connectBroker(config.amqpUrl, (err) => {
    if (shuttingDown) return;
    // No in-process reconnect: exit and let the orchestrator restart us.
    // Unacked messages are redelivered and the outbox keeps unpublished events.
    log.error({ err: err ? err.message : undefined }, 'lost broker connection, exiting');
    process.exit(1);
  });

  const carriers = buildCarrierRegistry(config, log);
  const service = new ShipmentService({
    repo,
    carriers,
    orders: new CoreApiClient(config.coreApiUrl, config.serviceAuthSecret, config.httpTimeoutMs),
    skus: new InventoryClient(config.inventoryUrl, config.serviceAuthSecret, config.httpTimeoutMs),
    log,
    options: config,
  });

  const outbox = new OutboxPublisher(repo, broker.publisher, log);
  const consumer = new EventConsumer(broker.channel, buildHandlers(service), log);
  const jobs = new JobRunner(log);

  jobs.add({ name: 'outbox', intervalMs: config.outboxPollMs, run: async () => void (await outbox.drain()) });
  jobs.add({
    name: 'tracking-poller',
    intervalMs: config.trackingPollSeconds * 1000,
    run: async () => void (await pollTracking(repo, carriers, service, log)),
  });
  jobs.add({
    name: 'label-retry',
    intervalMs: Math.max(1000, Math.floor((config.labelRetrySeconds * 1000) / 2)),
    run: async () => void (await retryLabels(repo, service, log)),
  });
  jobs.add({ name: 'cleanup', intervalMs: 60 * 60 * 1000, run: () => cleanup(repo, log) });

  await consumer.start();

  // Probe endpoint; the worker serves no other HTTP.
  const health = http.createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/healthz') return send(200, { status: 'ok' });
    if (req.url === '/readyz') {
      if (!broker.isOpen()) return send(503, { error: { code: 'not_ready', message: 'broker connection closed' } });
      repo.ping().then(
        () => send(200, { status: 'ok' }),
        (err) => send(503, { error: { code: 'not_ready', message: (err as Error).message } }),
      );
      return undefined;
    }
    return send(404, { error: { code: 'not_found', message: 'not found' } });
  });
  if (config.workerHealthPort > 0) {
    health.listen(config.workerHealthPort, '0.0.0.0');
  }

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'shutting down');
    const force = setTimeout(() => {
      log.error('shutdown timed out, exiting');
      process.exit(1);
    }, 20_000);
    force.unref();
    try {
      health.close();
      await consumer.stop();
      await jobs.stop();
      // flush whatever the last handlers wrote
      await outbox.drain().catch((err) => log.warn({ err: errInfo(err) }, 'final outbox drain failed'));
      await broker.close();
      await pool.end();
      process.exit(0);
    } catch (err) {
      log.error({ err: errInfo(err) }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  log.info(
    { trackingPollSeconds: config.trackingPollSeconds, carriers: carriers.list().map((c) => c.code) },
    'shipping-worker started',
  );
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
