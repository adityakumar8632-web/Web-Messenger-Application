import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { API_PREFIX } from '../../config/constants.js';
import type { MessageDeliveryService } from './message-delivery.service.js';

const convParams = z.object({ conversationId: z.string().uuid() }).strict();
const msgParams = z
  .object({ conversationId: z.string().uuid(), messageId: z.string().uuid() })
  .strict();

const sendMessageBody = z
  .object({
    clientMessageId: z.string().uuid(),
    mlsEpoch: z.number().int().nonnegative(),
    contentType: z.enum(['application', 'reaction', 'edit', 'tombstone']).default('application'),
    ciphertextBlob: z.string().min(24),
    replyToMessageId: z.string().uuid().optional(),
    attachmentIds: z.array(z.string().uuid()).max(10).optional(),
    clientTimestamp: z.string().datetime().optional(),
  })
  .strict();

const historyQuery = z
  .object({
    beforeSequence: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();

const syncQuery = z
  .object({
    afterSequence: z.coerce.number().int().nonnegative().default(0),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();

const receiptBody = z.object({ status: z.enum(['delivered', 'read']) }).strict();

export async function registerMessagingRoutes(
  app: FastifyInstance,
  deps: {
    messageService: MessageDeliveryService;
    authenticate: (req: FastifyRequest) => Promise<void>;
  }
): Promise<void> {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.post(
    `${API_PREFIX}/conversations/:conversationId/messages`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Messaging'],
        summary: 'Send an end-to-end encrypted message (REST fallback / primary durable write)',
        params: convParams,
        body: sendMessageBody,
      },
    },
    async (request, reply) => {
      const result = await deps.messageService.sendMessage({
        conversationId: request.params.conversationId,
        senderUserId: request.actor!.userId,
        senderDeviceId: request.actor!.deviceId,
        clientMessageId: request.body.clientMessageId,
        mlsEpoch: request.body.mlsEpoch,
        contentType: request.body.contentType,
        ciphertextBlob: request.body.ciphertextBlob,
        replyToMessageId: request.body.replyToMessageId,
        attachmentIds: request.body.attachmentIds,
        clientTimestamp: request.body.clientTimestamp,
      });

      return reply.status(result.deduplicated ? 200 : 201).send(result);
    }
  );

  typedApp.get(
    `${API_PREFIX}/conversations/:conversationId/messages`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Messaging'],
        summary: 'Fetch encrypted message history with sequence cursor pagination',
        params: convParams,
        querystring: historyQuery,
      },
    },
    async (request) => {
      return deps.messageService.getHistory({
        conversationId: request.params.conversationId,
        userId: request.actor!.userId,
        beforeSequence: request.query.beforeSequence,
        limit: request.query.limit,
      });
    }
  );

  typedApp.get(
    `${API_PREFIX}/conversations/:conversationId/messages/sync`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Messaging'],
        summary: 'Synchronize missed encrypted messages after a sequence cursor',
        params: convParams,
        querystring: syncQuery,
      },
    },
    async (request) => {
      return deps.messageService.syncAfterSequence({
        conversationId: request.params.conversationId,
        userId: request.actor!.userId,
        afterSequence: request.query.afterSequence,
        limit: request.query.limit,
      });
    }
  );

  typedApp.get(
    `${API_PREFIX}/conversations/:conversationId/messages/:messageId`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Messaging'],
        summary: 'Fetch a single encrypted message by ID',
        params: msgParams,
      },
    },
    async (request) => {
      const message = await deps.messageService.getMessageById(
        request.params.conversationId,
        request.params.messageId,
        request.actor!.userId
      );
      return { message };
    }
  );

  typedApp.post(
    `${API_PREFIX}/conversations/:conversationId/messages/:messageId/receipt`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Messaging'],
        summary: 'Submit a delivered/read receipt metadata update',
        params: msgParams,
        body: receiptBody,
      },
    },
    async (request) => {
      return deps.messageService.recordReceipt({
        conversationId: request.params.conversationId,
        messageId: request.params.messageId,
        userId: request.actor!.userId,
        status: request.body.status,
      });
    }
  );
}
