import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { API_PREFIX } from '../../config/constants.js';
import type { AttachmentsService } from './attachments.service.js';

const requestUploadSchema = z
  .object({
    conversationId: z.string().uuid(),
    ciphertextSizeBytes: z.number().int().positive(),
    ciphertextSha256: z.string().regex(/^[a-fA-F0-9]{64}$/, 'Must be a 64-char hex SHA-256 hash'),
  })
  .strict();

const attachmentParams = z.object({ attachmentId: z.string().uuid() }).strict();

export async function registerAttachmentRoutes(
  app: FastifyInstance,
  deps: {
    attachmentsService: AttachmentsService;
    authenticate: (req: FastifyRequest) => Promise<void>;
  }
): Promise<void> {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.post(
    `${API_PREFIX}/attachments/upload-url`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Attachments'],
        summary: 'Authorize and issue a short-lived signed upload URL for an encrypted blob',
        body: requestUploadSchema,
      },
    },
    async (request, reply) => {
      const result = await deps.attachmentsService.requestUpload({
        conversationId: request.body.conversationId,
        userId: request.actor!.userId,
        deviceId: request.actor!.deviceId,
        ciphertextSizeBytes: request.body.ciphertextSizeBytes,
        ciphertextSha256: request.body.ciphertextSha256,
        requestId: request.id,
      });
      return reply.status(201).send(result);
    }
  );

  typedApp.post(
    `${API_PREFIX}/attachments/:attachmentId/complete`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Attachments'],
        summary: 'Verify ciphertext upload and mark attachment ready',
        params: attachmentParams,
      },
    },
    async (request) => {
      return deps.attachmentsService.completeUpload({
        attachmentId: request.params.attachmentId,
        userId: request.actor!.userId,
      });
    }
  );

  typedApp.get(
    `${API_PREFIX}/attachments/:attachmentId/download-url`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Attachments'],
        summary: 'Authorize and issue a short-lived signed download URL for an encrypted blob',
        params: attachmentParams,
      },
    },
    async (request) => {
      return deps.attachmentsService.requestDownload({
        attachmentId: request.params.attachmentId,
        userId: request.actor!.userId,
      });
    }
  );

  typedApp.delete(
    `${API_PREFIX}/attachments/:attachmentId`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Attachments'],
        summary: 'Delete an encrypted attachment blob and mark metadata deleted',
        params: attachmentParams,
      },
    },
    async (request) => {
      await deps.attachmentsService.deleteAttachment({
        attachmentId: request.params.attachmentId,
        userId: request.actor!.userId,
        deviceId: request.actor!.deviceId,
        requestId: request.id,
      });
      return { deleted: true };
    }
  );
}
