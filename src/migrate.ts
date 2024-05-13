import { createPool } from './db/pool';
import { runMigrations } from './db/migrator';
import { createLogger, errInfo } from './logger';

async function main(): Promise<void> {
  const log = createLogger('shipping-migrate', process.env.LOG_LEVEL || 'info');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    log.error('DATABASE_URL is not set');
    process.exit(2);
  }
  const pool = createPool(databaseUrl, 'shipping-migrate');
  try {
    const result = await runMigrations(pool);
    log.info({ applied: result.applied, alreadyApplied: result.skipped.length }, 'migrations complete');
  } catch (err) {
    log.error({ err: errInfo(err) }, 'migration failed');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

void main();
