import { loadSandboxConfig } from '../config';
import { buildSandboxApp } from './app';

async function main(): Promise<void> {
  const config = loadSandboxConfig();
  const app = buildSandboxApp({
    config,
    logger: { name: 'carrier-sandbox', level: config.logLevel },
  });

  if (!config.apiKey) {
    app.log.warn('SANDBOX_API_KEY is not set, accepting requests without X-Carrier-Key');
  }

  const shutdown = (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  await app.listen({ host: '0.0.0.0', port: config.port });
  app.log.info(
    { pickupSeconds: config.pickupSeconds, transitSeconds: config.transitSeconds, deliverySeconds: config.deliverySeconds },
    'carrier-sandbox ready',
  );
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
