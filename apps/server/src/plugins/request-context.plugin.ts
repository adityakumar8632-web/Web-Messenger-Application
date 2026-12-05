import type { FastifyInstance } from 'fastify';
import { REQUEST_ID_HEADER } from '../config/constants.js';
import type { MetricsRegistry } from '../infrastructure/observability/metrics.registry.js';

export function registerRequestContextHooks(
  app: FastifyInstance,
  metrics: MetricsRegistry
): void {
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header(REQUEST_ID_HEADER, request.id);
    return payload;
  });

  app.addHook('onResponse', async (_request, reply) => {
    metrics.recordHttpRequest(reply.statusCode, reply.elapsedTime);
  });
}
