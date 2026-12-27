import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import { METRICS_TOKEN_HEADER } from '../config/constants.js';
import type { DatabaseClient } from '../infrastructure/database/client.js';
import { checkDatabaseHealth } from '../infrastructure/observability/database-health.check.js';
import type { MetricsRegistry } from '../infrastructure/observability/metrics.registry.js';
import { AppError } from '../shared/errors/app-error.js';
import { ErrorCodes } from '../shared/errors/error-codes.js';
import { timingSafeEqualStrings } from '../shared/utils/crypto-tokens.js';

export async function registerHealthRoutes(
  app: FastifyInstance,
  deps: { env: AppEnv; database: DatabaseClient; metrics: MetricsRegistry }
): Promise<void> {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/health/live',
    {
      schema: {
        tags: ['Operational'],
        summary: 'Process liveness probe',
        response: {
          200: z.object({
            status: z.literal('ok'),
            timestamp: z.string(),
            uptimeSeconds: z.number().int().nonnegative(),
          }),
        },
      },
    },
    async () => ({
      status: 'ok' as const,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    })
  );

  typedApp.get(
    '/health/ready',
    {
      schema: {
        tags: ['Operational'],
        summary: 'Readiness probe verifying PostgreSQL connectivity',
      },
    },
    async (_request, reply) => {
      const dbHealth = await checkDatabaseHealth(deps.database.pool);
      const timestamp = new Date().toISOString();
      if (dbHealth.status === 'down') {
        return reply.status(503).send({
          status: 'not_ready',
          timestamp,
          checks: { database: dbHealth },
        });
      }
      return reply.status(200).send({
        status: 'ready',
        timestamp,
        checks: { database: dbHealth },
      });
    }
  );

  typedApp.get(
    '/metrics',
    {
      schema: {
        tags: ['Operational'],
        summary: 'Protected operational metrics snapshot',
      },
    },
    async (request) => {
      const headerValue = request.headers[METRICS_TOKEN_HEADER];
      const providedToken = typeof headerValue === 'string' ? headerValue : '';
      if (!providedToken || !timingSafeEqualStrings(deps.env.METRICS_AUTH_TOKEN, providedToken)) {
        throw new AppError({
          code: ErrorCodes.UNAUTHORIZED,
          statusCode: 401,
          message: 'Valid metrics token is required.',
        });
      }

      return deps.metrics.snapshot({
        totalCount: deps.database.pool.totalCount,
        idleCount: deps.database.pool.idleCount,
        waitingCount: deps.database.pool.waitingCount,
      });
    }
  );


  if (deps.env.DEPLOYMENT_STAGE === 'staging') {
    typedApp.get(
      '/health/proxy-diagnostic',
      {
        schema: {
          tags: ['Operational'],
          summary: 'Temporary staging-only proxy diagnostic',
          response: {
            200: z.object({
              cfConnectingIpPresent: z.boolean(),
              forwardedForMarkerAccepted: z.boolean(),
              resolvedIpMatchesSocket: z.boolean(),
              forwardedForMarkerPresent: z.boolean(),
              forwardedForMarkerFirst: z.boolean(),
              forwardedForMarkerLast: z.boolean(),
              cfConnectingIpMarkerAccepted: z.boolean(),
              trueClientIpMarkerAccepted: z.boolean(),
            }),
          },
        },
      },
      async (request) => {
        const headerValue = request.headers[METRICS_TOKEN_HEADER];
        const providedToken = typeof headerValue === 'string' ? headerValue : '';

        if (
          !providedToken ||
          !timingSafeEqualStrings(deps.env.METRICS_AUTH_TOKEN, providedToken)
        ) {
          throw new AppError({
            code: ErrorCodes.UNAUTHORIZED,
            statusCode: 401,
            message: 'Valid metrics token is required.',
          });
        }

        const socketAddress = request.raw.socket.remoteAddress;
        const marker = '198.51.100.77';

        const forwardedForHeader = request.headers['x-forwarded-for'];

        const forwardedForValues =
          typeof forwardedForHeader === 'string'
            ? forwardedForHeader.split(',').map((value) => value.trim())
            : Array.isArray(forwardedForHeader)
              ? forwardedForHeader.flatMap((value) => value.split(',').map((item) => item.trim()))
              : [];

        return {
            forwardedForMarkerAccepted: request.ip === marker,

            resolvedIpMatchesSocket:
              typeof socketAddress === 'string' && request.ip === socketAddress,

            forwardedForMarkerPresent: forwardedForValues.includes(marker),
            forwardedForMarkerFirst: forwardedForValues[0] === marker,
            forwardedForMarkerLast:
              forwardedForValues[forwardedForValues.length - 1] === marker,

            cfConnectingIpMarkerAccepted:
              request.headers['cf-connecting-ip'] === marker,

            trueClientIpMarkerAccepted:
              request.headers['true-client-ip'] === marker,

            cfConnectingIpPresent:
            typeof request.headers['cf-connecting-ip'] === 'string' &&
            request.headers['cf-connecting-ip'].length > 0,
        };
      }
    );
  }

}
