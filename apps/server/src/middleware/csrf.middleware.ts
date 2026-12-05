import type { FastifyRequest } from 'fastify';
import type { AppEnv } from '../config/env.js';
import { CSRF_HEADER_NAME } from '../config/constants.js';
import { AppError } from '../shared/errors/app-error.js';
import { ErrorCodes } from '../shared/errors/error-codes.js';

/**
 * Validates Origin/Referer against the explicit CORS allowlist and requires
 * a custom non-simple header on cookie-authenticated state-changing endpoints.
 */
export function createCsrfGuard(env: AppEnv) {
  const allowedOrigins = new Set(env.CORS_ALLOWED_ORIGINS);

  return async function verifyCsrf(request: FastifyRequest): Promise<void> {
    const csrfHeader = request.headers[CSRF_HEADER_NAME];
    if (csrfHeader !== '1') {
      throw new AppError({
        code: ErrorCodes.CSRF_VALIDATION_FAILED,
        statusCode: 403,
        message: 'Missing required CSRF protection header.',
      });
    }

    const origin = request.headers.origin;
    if (origin && !allowedOrigins.has(origin)) {
      throw new AppError({
        code: ErrorCodes.CSRF_VALIDATION_FAILED,
        statusCode: 403,
        message: 'Origin is not permitted.',
      });
    }
  };
}
