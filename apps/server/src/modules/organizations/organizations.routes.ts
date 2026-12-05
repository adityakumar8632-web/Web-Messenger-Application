import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { API_PREFIX } from '../../config/constants.js';
import type { OrganizationsService } from './organizations.service.js';

const createOrgSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    slug: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[a-z0-9-]+$/, 'Slug must contain lowercase letters, numbers, and hyphens only'),
  })
  .strict();

const orgParamsSchema = z.object({ organizationId: z.string().uuid() }).strict();
const inviteOrgMemberSchema = z
  .object({
    email: z.string().email().max(254),
    role: z.enum(['admin', 'member']).default('member'),
  })
  .strict();

const invitationRespondParams = z.object({ invitationId: z.string().uuid() }).strict();
const invitationRespondBody = z.object({ accept: z.boolean() }).strict();
const memberParamsSchema = z
  .object({ organizationId: z.string().uuid(), userId: z.string().uuid() })
  .strict();
const changeRoleSchema = z.object({ role: z.enum(['owner', 'admin', 'member']) }).strict();

export async function registerOrganizationRoutes(
  app: FastifyInstance,
  deps: {
    organizationsService: OrganizationsService;
    authenticate: (req: FastifyRequest) => Promise<void>;
  }
): Promise<void> {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.post(
    `${API_PREFIX}/organizations`,
    {
      preHandler: [deps.authenticate],
      schema: { tags: ['Organizations'], summary: 'Create an organization', body: createOrgSchema },
    },
    async (request, reply) => {
      const org = await deps.organizationsService.createOrganization({
        userId: request.actor!.userId,
        deviceId: request.actor!.deviceId,
        name: request.body.name,
        slug: request.body.slug,
        requestId: request.id,
      });
      return reply.status(201).send({ organization: org });
    }
  );

  typedApp.get(
    `${API_PREFIX}/organizations`,
    {
      preHandler: [deps.authenticate],
      schema: { tags: ['Organizations'], summary: 'List organizations for current user' },
    },
    async (request) => {
      const items = await deps.organizationsService.listUserOrganizations(request.actor!.userId);
      return { organizations: items };
    }
  );

  typedApp.get(
    `${API_PREFIX}/organizations/:organizationId`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Organizations'],
        summary: 'Get organization details',
        params: orgParamsSchema,
      },
    },
    async (request) => {
      const organization = await deps.organizationsService.getOrganizationDetails(
        request.params.organizationId,
        request.actor!.userId
      );
      return { organization };
    }
  );

  typedApp.get(
    `${API_PREFIX}/organizations/:organizationId/members`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Organizations'],
        summary: 'List active organization members',
        params: orgParamsSchema,
      },
    },
    async (request) => {
      const members = await deps.organizationsService.listMembers(
        request.params.organizationId,
        request.actor!.userId
      );
      return { members };
    }
  );

  typedApp.post(
    `${API_PREFIX}/organizations/:organizationId/invitations`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Organizations'],
        summary: 'Invite a user to the organization',
        params: orgParamsSchema,
        body: inviteOrgMemberSchema,
      },
    },
    async (request, reply) => {
      const invitation = await deps.organizationsService.inviteMember({
        organizationId: request.params.organizationId,
        actorUserId: request.actor!.userId,
        actorDeviceId: request.actor!.deviceId,
        email: request.body.email,
        role: request.body.role,
        requestId: request.id,
      });
      return reply.status(201).send({ invitation });
    }
  );

  typedApp.post(
    `${API_PREFIX}/organizations/invitations/:invitationId/respond`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Organizations'],
        summary: 'Accept or decline an organization invitation',
        params: invitationRespondParams,
        body: invitationRespondBody,
      },
    },
    async (request) => {
      return deps.organizationsService.respondToInvitation({
        invitationId: request.params.invitationId,
        userId: request.actor!.userId,
        deviceId: request.actor!.deviceId,
        accept: request.body.accept,
        requestId: request.id,
      });
    }
  );

  typedApp.patch(
    `${API_PREFIX}/organizations/:organizationId/members/:userId/role`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Organizations'],
        summary: 'Change a member role within an organization',
        params: memberParamsSchema,
        body: changeRoleSchema,
      },
    },
    async (request) => {
      await deps.organizationsService.changeMemberRole({
        organizationId: request.params.organizationId,
        actorUserId: request.actor!.userId,
        actorDeviceId: request.actor!.deviceId,
        targetUserId: request.params.userId,
        newRole: request.body.role,
        requestId: request.id,
      });
      return { updated: true };
    }
  );

  typedApp.delete(
    `${API_PREFIX}/organizations/:organizationId/members/:userId`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Organizations'],
        summary: 'Remove a member from an organization',
        params: memberParamsSchema,
      },
    },
    async (request) => {
      await deps.organizationsService.removeMember({
        organizationId: request.params.organizationId,
        actorUserId: request.actor!.userId,
        actorDeviceId: request.actor!.deviceId,
        targetUserId: request.params.userId,
        requestId: request.id,
      });
      return { removed: true };
    }
  );
}
