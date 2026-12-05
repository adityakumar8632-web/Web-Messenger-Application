import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../config/env.js';

const validBaseEnv = {
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: '3001',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/groupchat_test',
  APP_ORIGIN: 'http://localhost:3000',
  CORS_ALLOWED_ORIGINS: 'http://localhost:3000,https://chat.example.com',
  JWT_ACCESS_SECRET: 'test_jwt_secret_must_be_at_least_32_characters_long',
  COOKIE_SECRET: 'test_cookie_secret_must_be_at_least_32_characters_long',
  METRICS_AUTH_TOKEN: 'test_metrics_token_1234567890_abcdef',
};

describe('parseEnv', () => {
  it('parses valid environment variables and splits CORS origins', () => {
    const parsed = parseEnv(validBaseEnv);
    expect(parsed.PORT).toBe(3001);
    expect(parsed.CORS_ALLOWED_ORIGINS).toEqual([
      'http://localhost:3000',
      'https://chat.example.com',
    ]);
  });

  it('rejects wildcard CORS origin', () => {
    expect(() => parseEnv({ ...validBaseEnv, CORS_ALLOWED_ORIGINS: '*' })).toThrow(/Wildcard/);
  });

  it('rejects non-postgres DATABASE_URL', () => {
    expect(() =>
      parseEnv({ ...validBaseEnv, DATABASE_URL: 'mysql://user:pass@localhost:3306/db' })
    ).toThrow(/PostgreSQL/);
  });

  it('rejects memory storage in production', () => {
    expect(() =>
      parseEnv({ ...validBaseEnv, NODE_ENV: 'production', STORAGE_PROVIDER: 'memory' })
    ).toThrow(/STORAGE_PROVIDER=memory/);
  });
});
