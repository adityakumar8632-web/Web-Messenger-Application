import { Pool } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { AppEnv } from '../../config/env.js';
import * as schema from './schema/index.js';

export type Database = NodePgDatabase<typeof schema>;

export interface DatabaseClient {
  pool: Pool;
  db: Database;
  close: () => Promise<void>;
}

export function createDatabaseClient(env: AppEnv): DatabaseClient {
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    ssl: new URL(env.DATABASE_URL).searchParams.get('sslmode') === 'require'
    ? { rejectUnauthorized: false }
    : undefined,
    max: env.DB_POOL_MAX,
    idleTimeoutMillis: env.DB_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: env.DB_CONNECTION_TIMEOUT_MS,
    application_name: 'secure-business-group-chat',
  });

  const db = drizzle(pool, { schema });

  return {
    pool,
    db,
    close: async () => {
      await pool.end();
    },
  };
}
