import { AppError } from '../../shared/errors/app-error.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';

const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Validates opaque base64-encoded MLS RFC 9420 protocol artefacts without
 * attempting decryption or inspecting private/plaintext material.
 */
export function assertValidOpaqueMlsBlob(
  blob: string,
  maxDecodedBytes: number,
  fieldName = 'payloadBlob'
): number {
  if (!blob || blob.length % 4 !== 0 || !BASE64_REGEX.test(blob)) {
    throw new AppError({
      code: ErrorCodes.VALIDATION_ERROR,
      statusCode: 400,
      message: `${fieldName} must be valid standard base64.`,
    });
  }

  const decodedBytes = Buffer.byteLength(blob, 'base64');
  if (decodedBytes < 16) {
    throw new AppError({
      code: ErrorCodes.VALIDATION_ERROR,
      statusCode: 400,
      message: `${fieldName} is too small to be a valid MLS protocol artefact.`,
    });
  }

  if (decodedBytes > maxDecodedBytes) {
    throw new AppError({
      code: ErrorCodes.PAYLOAD_TOO_LARGE,
      statusCode: 413,
      message: `${fieldName} exceeds the maximum permitted size of ${maxDecodedBytes} bytes.`,
    });
  }

  return decodedBytes;
}

export function assertExpectedEpoch(currentEpoch: number, submittedEpoch: number): void {
  if (submittedEpoch !== currentEpoch) {
    throw new AppError({
      code: ErrorCodes.PROTOCOL_EPOCH_CONFLICT,
      statusCode: 409,
      message: `MLS epoch mismatch: expected epoch ${currentEpoch}, received ${submittedEpoch}.`,
    });
  }
}
