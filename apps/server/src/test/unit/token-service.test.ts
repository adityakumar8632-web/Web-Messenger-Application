import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../config/env.js';
import { TokenService } from '../../modules/auth/token.service.js';

const env = parseEnv({
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: '3001',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/groupchat_test',
  APP_ORIGIN: 'http://localhost:3000',
  CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
  JWT_ACCESS_SECRET: 'unit_test_jwt_secret_at_least_32_chars_long_1234',
  COOKIE_SECRET: 'unit_test_cookie_secret_at_least_32_chars_long',
  METRICS_AUTH_TOKEN: 'unit_test_metrics_token_1234567890_abcdef',
});

describe('TokenService', () => {
  it('signs and verifies HS256 access tokens with actor claims', async () => {
    const service = new TokenService(env);
    const token = await service.signAccessToken({
      userId: '11111111-1111-4111-8111-111111111111',
      deviceId: '22222222-2222-4222-8222-222222222222',
      sessionId: '33333333-3333-4333-8333-333333333333',
      emailVerified: true,
    });

    const verified = await service.verifyAccessToken(token);
    expect(verified).toEqual({
      userId: '11111111-1111-4111-8111-111111111111',
      deviceId: '22222222-2222-4222-8222-222222222222',
      sessionId: '33333333-3333-4333-8333-333333333333',
      emailVerified: true,
    });
  });

  it('rejects tampered or unsigned tokens', async () => {
    const service = new TokenService(env);
    const fakeAlgNone =
      Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url') +
      '.' +
      Buffer.from(JSON.stringify({ sub: 'attacker' })).toString('base64url') +
      '.';

    await expect(service.verifyAccessToken(fakeAlgNone)).rejects.toThrow();
  });
});
