import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { API_PREFIX, MAX_ACTIVE_GROUP_MEMBERS } from '../../config/constants.js';
import type { ConversationMembershipService } from './conversation-membership.service.js';

const createConversationSchema = z
  .object({
    organizationId: z.string().uuid(),
    type: z.enum(['direct', 'group']),
    title: z.string().trim().min(1).max(120).optional(),
    initialMemberUserIds: z.array(z.string().uuid()).max(MAX_ACTIVE_GROUP_MEMBERS).default([]),
    mlsGroupId: z.string().min(16).max(128).optional(),
  })
  .strict();

const listConversationsQuery = z
  .object({
    organizationId: z.string().uuid().optional(),
    cursor: z.string().datetime().optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();

const convParamsSchema = z.object({ conversationId: z.string().uuid() }).strict();
const addMemberSchema = z
  .object({
    userId: z.string().uuid(),
    role: z.enum(['admin', 'member']).default('member'),
  })
  .strict();
const removeMemberParams = z
  .object({ conversationId: z.string().uuid(), userId: z.string().uuid() })
  .strict();
const inviteMemberBody = z.object({ userId: z.string().uuid() }).strict();
const invitationParams = z.object({ invitationId: z.string().uuid() }).strict();
const transferOwnerBody = z.object({ newOwnerUserId: z.string().uuid() }).strict();

export async function registerConversationRoutes(
  app: FastifyInstance,
  deps: {
    conversationService: ConversationMembershipService;
    authenticate: (req: FastifyRequest) => Promise<void>;
  }
): Promise<void> {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.post(
    `${API_PREFIX}/conversations`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Conversations'],
        summary: 'Create a direct or group conversation (max 100 members)',
        body: createConversationSchema,
      },
    },
    async (request, reply) => {
      const conversation = await deps.conversationService.createConversation({
        organizationId: request.body.organizationId,
        creatorUserId: request.actor!.userId,
        creatorDeviceId: request.actor!.deviceId,
        type: request.body.type,
        title: request.body.title,
        initialMemberUserIds: request.body.initialMemberUserIds,
        mlsGroupId: request.body.mlsGroupId,
        requestId: request.id,
      });
      return reply.status(201).send({ conversation });
    }
  );

  typedApp.get(
    `${API_PREFIX}/conversations`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Conversations'],
        summary: 'List current user conversations with cursor pagination',
        querystring: listConversationsQuery,
      },
    },
    async (request) => {
      return deps.conversationService.listUserConversations({
        userId: request.actor!.userId,
        organizationId: request.query.organizationId,
        cursorUpdatedAt: request.query.cursor,
        limit: request.query.limit,
      });
    }
  );

  typedApp.get(
    `${API_PREFIX}/conversations/:conversationId`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Conversations'],
        summary: 'Get conversation metadata',
        params: convParamsSchema,
      },
    },
    async (request) => {
      const membership = await deps.conversationService.requireActiveMember(
        request.params.conversationId,
        request.actor!.userId
      );
      return { conversation: membership };
    }
  );

  typedApp.get(
    `${API_PREFIX}/conversations/:conversationId/members`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Conversations'],
        summary: 'List active conversation members',
        params: convParamsSchema,
      },
    },
    async (request) => {
      const members = await deps.conversationService.listActiveMembers(
        request.params.conversationId,
        request.actor!.userId
      );
      return { members };
    }
  );

  typedApp.post(
    `${API_PREFIX}/conversations/:conversationId/members`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Conversations'],
        summary: 'Add a member atomically enforcing the 100-member limit',
        params: convParamsSchema,
        body: addMemberSchema,
      },
    },
    async (request, reply) => {
      const member = await deps.conversationService.addMember({
        conversationId: request.params.conversationId,
        actorUserId: request.actor!.userId,
        actorDeviceId: request.actor!.deviceId,
        targetUserId: request.body.userId,
        role: request.body.role,
        requestId: request.id,
      });
      return reply.status(201).send({ member });
    }
  );

  typedApp.post(
    `${API_PREFIX}/conversations/:conversationId/invitations`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Conversations'],
        summary: 'Create a pending conversation invitation',
        params: convParamsSchema,
        body: inviteMemberBody,
      },
    },
    async (request, reply) => {
      const invitation = await deps.conversationService.createInvitation({
        conversationId: request.params.conversationId,
        actorUserId: request.actor!.userId,
        actorDeviceId: request.actor!.deviceId,
        targetUserId: request.body.userId,
        requestId: request.id,
      });
      return reply.status(201).send({ invitation });
    }
  );

  typedApp.post(
    `${API_PREFIX}/conversations/invitations/:invitationId/accept`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Conversations'],
        summary: 'Accept a conversation invitation with atomic capacity check',
        params: invitationParams,
      },
    },
    async (request) => {
      const member = await deps.conversationService.acceptInvitation({
        invitationId: request.params.invitationId,
        userId: request.actor!.userId,
        deviceId: request.actor!.deviceId,
        requestId: request.id,
      });
      return { member };
    }
  );

  typedApp.delete(
    `${API_PREFIX}/conversations/:conversationId/members/:userId`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Conversations'],
        summary: 'Remove a member from a conversation',
        params: removeMemberParams,
      },
    },
    async (request) => {
      await deps.conversationService.removeMember({
        conversationId: request.params.conversationId,
        actorUserId: request.actor!.userId,
        actorDeviceId: request.actor!.deviceId,
        targetUserId: request.params.userId,
        requestId: request.id,
      });
      return { removed: true };
    }
  );

  typedApp.post(
    `${API_PREFIX}/conversations/:conversationId/leave`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Conversations'],
        summary: 'Leave a conversation',
        params: convParamsSchema,
      },
    },
    async (request) => {
      await deps.conversationService.removeMember({
        conversationId: request.params.conversationId,
        actorUserId: request.actor!.userId,
        actorDeviceId: request.actor!.deviceId,
        targetUserId: request.actor!.userId,
        requestId: request.id,
      });
      return { left: true };
    }
  );

  typedApp.post(
    `${API_PREFIX}/conversations/:conversationId/transfer-ownership`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Conversations'],
        summary: 'Transfer conversation ownership to another active member',
        params: convParamsSchema,
        body: transferOwnerBody,
      },
    },
    async (request) => {
      await deps.conversationService.transferOwnership({
        conversationId: request.params.conversationId,
        actorUserId: request.actor!.userId,
        actorDeviceId: request.actor!.deviceId,
        newOwnerUserId: request.body.newOwnerUserId,
        requestId: request.id,
      });
      return { transferred: true };
    }
  );
}
