import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { buildApp } from '../../app.js';
import { parseEnv } from '../../config/env.js';
import type { DatabaseClient } from '../../infrastructure/database/client.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: '3001',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/groupchat_test',
  APP_ORIGIN: 'http://localhost:3000',
  CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
  JWT_ACCESS_SECRET: 'test_jwt_secret_must_be_at_least_32_characters_long',
  COOKIE_SECRET: 'test_cookie_secret_must_be_at_least_32_characters_long',
  STORAGE_PROVIDER: 'memory',
  EMAIL_PROVIDER: 'noop',
  METRICS_AUTH_TOKEN: 'test_metrics_token_1234567890_abcdef',
});

function createStubDatabase(queryImpl: () => Promise<unknown>): DatabaseClient {
  const pool = {
    query: vi.fn(queryImpl),
    totalCount: 2,
    idleCount: 1,
    waitingCount: 0,
    end: vi.fn(async () => undefined),
  } as unknown as Pool;

  return {
    pool,
    db: {} as DatabaseClient['db'],
    close: async () => undefined,
  };
}

describe('Operational routes', () => {
  it('GET /health/live returns 200 and echoes x-request-id', async () => {
    const runtime = await buildApp({
      env: testEnv,
      database: createStubDatabase(async () => ({ rows: [{ '?column?': 1 }] })),
      enableRealtime: false,
      enableOutboxWorker: false,
    });

    const res = await runtime.app.inject({
      method: 'GET',
      url: '/health/live',
      headers: { 'x-request-id': 'req-test-12345678' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['x-request-id']).toBe('req-test-12345678');
    await runtime.close();
  });

  it('GET /health/ready returns 503 when PostgreSQL is down', async () => {
    const runtime = await buildApp({
      env: testEnv,
      database: createStubDatabase(async () => {
        throw new Error('ECONNREFUSED');
      }),
      enableRealtime: false,
      enableOutboxWorker: false,
    });

    const res = await runtime.app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(503);
    await runtime.close();
  });

  it('GET /metrics enforces X-Metrics-Token', async () => {
    const runtime = await buildApp({
      env: testEnv,
      database: createStubDatabase(async () => ({ rows: [] })),
      enableRealtime: false,
      enableOutboxWorker: false,
    });

    const denied = await runtime.app.inject({ method: 'GET', url: '/metrics' });
    expect(denied.statusCode).toBe(401);

    const ok = await runtime.app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { 'x-metrics-token': testEnv.METRICS_AUTH_TOKEN },
    });
    expect(ok.statusCode).toBe(200);
    await runtime.close();
  });
});
