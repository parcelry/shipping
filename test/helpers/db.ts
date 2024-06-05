import { Pool } from 'pg';
import { createPool } from '../../src/db/pool';
import { runMigrations } from '../../src/db/migrator';

/** Integration suites only run when a database is provided. */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

export async function setupDatabase(): Promise<Pool> {
  if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is not set');
  const pool = createPool(TEST_DATABASE_URL, 'shipping-test');
  await runMigrations(pool);
  return pool;
}

export async function truncateAll(pool: Pool): Promise<void> {
  await pool.query('TRUNCATE shipments, tracking_events, labels, processed_events, outbox RESTART IDENTITY CASCADE');
}
