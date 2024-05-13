import { Pool, types } from 'pg';

// int8 (count(*), bigserial) as number; values here never get near 2^53
types.setTypeParser(20, (value) => parseInt(value, 10));

export function createPool(databaseUrl: string, applicationName: string): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: applicationName,
  });
}
