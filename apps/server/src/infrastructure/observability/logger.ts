import type { LoggerOptions } from 'pino';
import type { AppEnv } from '../../config/env.js';
import { SERVICE_NAME } from '../../config/constants.js';

export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-metrics-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.refreshToken',
  '*.accessToken',
  '*.resetToken',
  '*.verificationToken',
  '*.privateKey',
  '*.decryptionKey',
  '*.plaintext',
  '*.ciphertextBlob',
  '*.secret',
  'password',
  'refreshToken',
  'accessToken',
  'privateKey',
];

export function buildLoggerOptions(env: Pick<AppEnv, 'LOG_LEVEL' | 'NODE_ENV'>): LoggerOptions {
  return {
    level: env.LOG_LEVEL,
    base: {
      service: SERVICE_NAME,
      environment: env.NODE_ENV,
    },
    timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
    redact: {
      paths: LOG_REDACT_PATHS,
      censor: '[REDACTED]',
    },
    formatters: {
      level(label) {
        return { severity: label };
      },
    },
  };
}
