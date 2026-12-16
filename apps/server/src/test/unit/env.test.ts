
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

  it('allows memory storage and noop email in staging while enforcing production secrets', () => {
    const parsed = parseEnv({
      ...validBaseEnv,
      NODE_ENV: 'production',
      DEPLOYMENT_STAGE: 'staging',
      STORAGE_PROVIDER: 'memory',
      EMAIL_PROVIDER: 'noop',
    });

    expect(parsed.DEPLOYMENT_STAGE).toBe('staging');
    expect(parsed.STORAGE_PROVIDER).toBe('memory');
    expect(parsed.EMAIL_PROVIDER).toBe('noop');
  });

  it('defaults DEPLOYMENT_STAGE to production', () => {
    const parsed = parseEnv(validBaseEnv);
    expect(parsed.DEPLOYMENT_STAGE).toBe('production');
  });

  it('rejects memory storage in production', () => {
    expect(() =>
      parseEnv({ ...validBaseEnv, NODE_ENV: 'production', STORAGE_PROVIDER: 'memory' })
    ).toThrow(/STORAGE_PROVIDER=memory/);
  });

  it('rejects placeholder JWT secrets in production', () => {
    expect(() =>
      parseEnv({
        ...validBaseEnv,
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'replace_with_a_cryptographically_random_32_char_jwt_secret',
      })
    ).toThrow(/JWT_ACCESS_SECRET.*placeholder/);
  });

  it('rejects placeholder cookie and metrics secrets in production', () => {
    expect(() =>
      parseEnv({
        ...validBaseEnv,
        NODE_ENV: 'production',
        COOKIE_SECRET: 'replace_with_a_cryptographically_random_32_char_cookie_secret',
      })
    ).toThrow(/COOKIE_SECRET.*placeholder/);

    expect(() =>
      parseEnv({
        ...validBaseEnv,
        NODE_ENV: 'production',
        METRICS_AUTH_TOKEN: 'replace_with_a_random_32_char_metrics_token_for_dev',
      })
    ).toThrow(/METRICS_AUTH_TOKEN.*placeholder/);
  });

  it('rejects default MinIO credentials in production', () => {
    expect(() =>
      parseEnv({
        ...validBaseEnv,
        NODE_ENV: 'production',
        S3_ENDPOINT: 'https://storage.example.com',
        S3_ACCESS_KEY_ID: 'minioadmin',
        S3_SECRET_ACCESS_KEY: 'a-real-looking-secret-value-that-is-long-enough',
      })
    ).toThrow(/S3 credentials.*default or placeholder/);
  });

  it('rejects a placeholder S3 secret in production', () => {
    expect(() =>
      parseEnv({
        ...validBaseEnv,
        NODE_ENV: 'production',
        S3_ENDPOINT: 'https://storage.example.com',
        S3_ACCESS_KEY_ID: 'production-access-key',
        S3_SECRET_ACCESS_KEY: 'replace_with_local_minio_password',
      })
    ).toThrow(/S3 credentials.*default or placeholder/);
  });

  it('requires an explicit S3 endpoint in production', () => {
    expect(() =>
      parseEnv({
        ...validBaseEnv,
        NODE_ENV: 'production',
        S3_ACCESS_KEY_ID: 'production-access-key',
        S3_SECRET_ACCESS_KEY: 'a-real-looking-secret-value-that-is-long-enough',
      })
    ).toThrow(/S3_ENDPOINT is required/);
  });

  it.each(['console', 'noop'] as const)(
    'rejects %s email delivery in production',
    (EMAIL_PROVIDER) => {
      expect(() =>
        parseEnv({
          ...validBaseEnv,
          NODE_ENV: 'production',
          S3_ENDPOINT: 'https://storage.example.com',
          S3_ACCESS_KEY_ID: 'production-access-key',
          S3_SECRET_ACCESS_KEY: 'a-real-looking-secret-value-that-is-long-enough',
          JWT_ACCESS_SECRET: 'production-jwt-secret-value-that-is-long-enough',
          COOKIE_SECRET: 'production-cookie-secret-value-that-is-long-enough',
          METRICS_AUTH_TOKEN: 'production-metrics-token-value-that-is-long-enough',
          EMAIL_PROVIDER,
        })
      ).toThrow(/real delivery provider.*console and noop/);
    }
  );
});
