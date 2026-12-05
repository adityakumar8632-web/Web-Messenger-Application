import { describe, expect, it } from 'vitest';
import {
  assertExpectedEpoch,
  assertValidOpaqueMlsBlob,
} from '../../modules/encryption/mls-envelope.validator.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';

describe('MLS opaque envelope validation', () => {
  it('accepts valid base64 blobs within size bounds', () => {
    const validBlob = Buffer.alloc(64, 0xab).toString('base64');
    expect(assertValidOpaqueMlsBlob(validBlob, 1024)).toBe(64);
  });

  it('rejects non-base64, undersized, and oversized blobs', () => {
    expect(() => assertValidOpaqueMlsBlob('not-valid-base64!!!', 1024)).toThrow();
    const tiny = Buffer.alloc(8, 1).toString('base64');
    expect(() => assertValidOpaqueMlsBlob(tiny, 1024)).toThrow();
    const huge = Buffer.alloc(2048, 1).toString('base64');
    expect(() => assertValidOpaqueMlsBlob(huge, 1024)).toThrowError(
      expect.objectContaining({ code: ErrorCodes.PAYLOAD_TOO_LARGE })
    );
  });

  it('detects MLS epoch conflicts', () => {
    expect(() => assertExpectedEpoch(3, 3)).not.toThrow();
    expect(() => assertExpectedEpoch(3, 2)).toThrowError(
      expect.objectContaining({ code: ErrorCodes.PROTOCOL_EPOCH_CONFLICT })
    );
  });
});
