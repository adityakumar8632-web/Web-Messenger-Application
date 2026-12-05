import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { API_PREFIX, MAX_KEY_PACKAGES_PER_UPLOAD } from '../../config/constants.js';
import type { EncryptionService } from './encryption.service.js';

const publishKeyPackagesSchema = z
  .object({
    packages: z
      .array(
        z
          .object({
            keyPackageRef: z.string().min(16).max(128),
            cipherSuite: z.string().min(4).max(128),
            keyPackageBlob: z.string().min(24),
            expiresAt: z.string().datetime(),
          })
          .strict()
      )
      .min(1)
      .max(MAX_KEY_PACKAGES_PER_UPLOAD),
  })
  .strict();

const claimKeyPackageSchema = z
  .object({
    targetUserId: z.string().uuid(),
    targetDeviceId: z.string().uuid().optional(),
  })
  .strict();

const convParams = z.object({ conversationId: z.string().uuid() }).strict();

const submitProtocolMessageSchema = z
  .object({
    messageType: z.enum(['proposal', 'commit', 'welcome']),
    epoch: z.number().int().nonnegative(),
    payloadBlob: z.string().min(24),
    targetUserId: z.string().uuid().optional(),
    targetDeviceId: z.string().uuid().optional(),
  })
  .strict();

const listProtocolQuery = z
  .object({
    fromEpoch: z.coerce.number().int().nonnegative().default(0),
  })
  .strict();

export async function registerEncryptionRoutes(
  app: FastifyInstance,
  deps: { encryptionService: EncryptionService; authenticate: (req: FastifyRequest) => Promise<void> }
): Promise<void> {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.post(
    `${API_PREFIX}/encryption/key-packages`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Encryption (MLS)'],
        summary: 'Publish one-time MLS KeyPackages for the authenticated device',
        body: publishKeyPackagesSchema,
      },
    },
    async (request, reply) => {
      const result = await deps.encryptionService.publishKeyPackages({
        userId: request.actor!.userId,
        deviceId: request.actor!.deviceId,
        packages: request.body.packages,
        requestId: request.id,
      });
      return reply.status(201).send(result);
    }
  );

  typedApp.get(
    `${API_PREFIX}/encryption/key-packages/count`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Encryption (MLS)'],
        summary: 'Get remaining available MLS KeyPackages for the current device',
      },
    },
    async (request) => {
      const availableCount = await deps.encryptionService.getAvailableKeyPackageCount(
        request.actor!.userId,
        request.actor!.deviceId
      );
      return { availableCount };
    }
  );

  typedApp.post(
    `${API_PREFIX}/encryption/key-packages/claim`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Encryption (MLS)'],
        summary: 'Atomically claim a one-time MLS KeyPackage for adding a device to a group',
        body: claimKeyPackageSchema,
      },
    },
    async (request) => {
      const keyPackage = await deps.encryptionService.claimKeyPackage({
        claimantUserId: request.actor!.userId,
        claimantDeviceId: request.actor!.deviceId,
        targetUserId: request.body.targetUserId,
        targetDeviceId: request.body.targetDeviceId,
        requestId: request.id,
      });
      return { keyPackage };
    }
  );

  typedApp.post(
    `${API_PREFIX}/conversations/:conversationId/encryption/protocol-messages`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Encryption (MLS)'],
        summary: 'Submit an opaque MLS Proposal, Commit, or Welcome message',
        params: convParams,
        body: submitProtocolMessageSchema,
      },
    },
    async (request, reply) => {
      const protocolMessage = await deps.encryptionService.submitProtocolMessage({
        conversationId: request.params.conversationId,
        senderUserId: request.actor!.userId,
        senderDeviceId: request.actor!.deviceId,
        messageType: request.body.messageType,
        epoch: request.body.epoch,
        payloadBlob: request.body.payloadBlob,
        targetUserId: request.body.targetUserId,
        targetDeviceId: request.body.targetDeviceId,
        requestId: request.id,
      });
      return reply.status(201).send({ protocolMessage });
    }
  );

  typedApp.get(
    `${API_PREFIX}/conversations/:conversationId/encryption/protocol-messages`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Encryption (MLS)'],
        summary: 'Fetch opaque MLS protocol messages from a starting epoch',
        params: convParams,
        querystring: listProtocolQuery,
      },
    },
    async (request) => {
      const protocolMessages = await deps.encryptionService.listProtocolMessages({
        conversationId: request.params.conversationId,
        userId: request.actor!.userId,
        deviceId: request.actor!.deviceId,
        fromEpoch: request.query.fromEpoch,
      });
      return { protocolMessages };
    }
  );

  typedApp.get(
    `${API_PREFIX}/conversations/:conversationId/encryption/devices`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Encryption (MLS)'],
        summary: 'List active cryptographic device identities for conversation members',
        params: convParams,
      },
    },
    async (request) => {
      const deviceIdentities =
        await deps.encryptionService.listActiveDeviceIdentitiesForConversation(
          request.params.conversationId,
          request.actor!.userId
        );
      return { devices: deviceIdentities };
    }
  );
}
