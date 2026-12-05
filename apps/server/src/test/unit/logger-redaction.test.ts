import { describe, expect, it } from 'vitest';
import { LOG_REDACT_PATHS, buildLoggerOptions } from '../../infrastructure/observability/logger.js';

describe('logger redaction', () => {
  it('redacts credentials, tokens, private keys, plaintext, and ciphertext', () => {
    expect(LOG_REDACT_PATHS).toContain('req.headers.authorization');
    expect(LOG_REDACT_PATHS).toContain('req.headers.cookie');
    expect(LOG_REDACT_PATHS).toContain('*.privateKey');
    expect(LOG_REDACT_PATHS).toContain('*.plaintext');
    expect(LOG_REDACT_PATHS).toContain('*.ciphertextBlob');

    const opts = buildLoggerOptions({ LOG_LEVEL: 'info', NODE_ENV: 'production' });
    expect(opts.redact).toEqual({ paths: LOG_REDACT_PATHS, censor: '[REDACTED]' });
  });
});
