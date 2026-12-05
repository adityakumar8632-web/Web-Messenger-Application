import type { Pool } from 'pg';

export interface DatabaseHealthResult {
  status: 'up' | 'down';
  latencyMs: number;
}

export async function checkDatabaseHealth(pool: Pool): Promise<DatabaseHealthResult> {
  const startedAt = performance.now();
  try {
    await pool.query('SELECT 1');
    return {
      status: 'up',
      latencyMs: Number((performance.now() - startedAt).toFixed(2)),
    };
  } catch {
    return {
      status: 'down',
      latencyMs: Number((performance.now() - startedAt).toFixed(2)),
    };
  }
}
