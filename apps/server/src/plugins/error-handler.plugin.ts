import type { FastifyError, FastifyInstance } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { AppError } from '../shared/errors/app-error.js';
import { ErrorCodes } from '../shared/errors/error-codes.js';

export function registerErrorHandler(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    return reply.status(404).send({
      error: {
        code: ErrorCodes.RESOURCE_NOT_FOUND,
        message: 'The requested resource was not found.',
        requestId: request.id,
      },
    });
  });

  app.setErrorHandler((error: FastifyError | AppError | Error, request, reply) => {
    if (error instanceof AppError) {
      if (error.statusCode >= 500) {
        request.log.error({ err: error, errorCode: error.code }, 'Application error');
      } else {
        request.log.warn({ errorCode: error.code }, error.message);
      }

      return reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.expose ? error.message : 'An internal error occurred.',
          requestId: request.id,
        },
      });
    }

    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.status(400).send({
        error: {
          code: ErrorCodes.VALIDATION_ERROR,
          message: 'Request validation failed.',
          requestId: request.id,
        },
      });
    }

    const fastifyError = error as FastifyError;
    if (fastifyError.statusCode === 413) {
      return reply.status(413).send({
        error: {
          code: ErrorCodes.PAYLOAD_TOO_LARGE,
          message: 'Request payload exceeds the maximum allowed size.',
          requestId: request.id,
        },
      });
    }
    if (fastifyError.statusCode === 429) {
      return reply.status(429).send({
        error: {
          code: ErrorCodes.RATE_LIMIT_EXCEEDED,
          message: 'Too many requests. Please try again later.',
          requestId: request.id,
        },
      });
    }
    if (fastifyError.code === 'FST_ERR_CTP_INVALID_JSON_BODY') {
      return reply.status(400).send({
        error: {
          code: ErrorCodes.INVALID_JSON,
          message: 'Malformed JSON request body.',
          requestId: request.id,
        },
      });
    }

    // PostgreSQL unique constraint violation (23505)
    const pgCode = (error as { code?: string }).code;
    if (pgCode === '23505') {
      return reply.status(409).send({
        error: {
          code: ErrorCodes.CONFLICT,
          message: 'Resource already exists.',
          requestId: request.id,
        },
      });
    }

    request.log.error({ err: error }, 'Unhandled server error');
    return reply.status(500).send({
      error: {
        code: ErrorCodes.INTERNAL_SERVER_ERROR,
        message: 'An unexpected error occurred.',
        requestId: request.id,
      },
    });
  });
}
