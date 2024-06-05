import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultMigrationsDir, listMigrationFiles, runMigrations } from '../../src/db/migrator';
import { createPool } from '../../src/db/pool';
import { TEST_DATABASE_URL } from '../helpers/db';

describe.skipIf(!TEST_DATABASE_URL)('migrations', () => {
  let pool: Pool;
  const schema = `mig_test_${process.pid}`;

  beforeAll(async () => {
    const admin = createPool(TEST_DATABASE_URL!, 'shipping-test');
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();
    // a scratch schema so this suite can start from nothing
    const url = new URL(TEST_DATABASE_URL!);
    url.searchParams.set('options', `-c search_path=${schema}`);
    pool = createPool(url.toString(), 'shipping-test');
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  });

  it('applies every migration to an empty database, in order', async () => {
    const files = listMigrationFiles(defaultMigrationsDir());
    expect(files.length).toBeGreaterThan(0);
    expect(files).toEqual([...files].sort());

    const result = await runMigrations(pool);
    expect(result.applied).toEqual(files.map((f) => f.replace(/\.sql$/, '')));
    expect(result.skipped).toEqual([]);

    const versions = await pool.query('SELECT version FROM schema_migrations ORDER BY version');
    expect(versions.rows.map((r) => r.version)).toEqual(result.applied);
  });

  it('is a no-op the second time', async () => {
    const result = await runMigrations(pool);
    expect(result.applied).toEqual([]);
    expect(result.skipped.length).toBe(listMigrationFiles(defaultMigrationsDir()).length);
  });

  it('creates the tables the service needs', async () => {
    const res = await pool.query('SELECT table_name FROM information_schema.tables WHERE table_schema = $1', [schema]);
    expect(res.rows.map((r) => r.table_name).sort()).toEqual(
      ['labels', 'outbox', 'processed_events', 'schema_migrations', 'shipments', 'tracking_events'].sort(),
    );
  });

  it('allows one shipment per order', async () => {
    const insert = `INSERT INTO shipments (id, order_id, customer_id, ship_to) VALUES (gen_random_uuid(), $1, gen_random_uuid(), '{}')`;
    const orderId = '7d1f4a5e-58a1-4d3c-8f0e-3d5e6f7a8b90';
    await pool.query(insert, [orderId]);
    await expect(pool.query(insert, [orderId])).rejects.toThrowError(/shipments_order_id_key/);
  });
});
