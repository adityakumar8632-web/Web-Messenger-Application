import { and, eq, sql } from 'drizzle-orm';
import type { Database } from '../../infrastructure/database/client.js';
import {
  organizationInvitations,
  organizationMembers,
  organizations,
  users,
} from '../../infrastructure/database/schema/index.js';
import type { AuditService } from '../audit/audit.service.js';
import { AppError } from '../../shared/errors/app-error.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';
import { normalizeEmail } from '../../shared/utils/crypto-tokens.js';

export type OrganizationRole = 'owner' | 'admin' | 'member';

export function canManageOrgMembers(role: OrganizationRole): boolean {
  return role === 'owner' || role === 'admin';
}

export class OrganizationsService {
  constructor(
    private readonly db: Database,
    private readonly auditService: AuditService
  ) {}

  public async requireMembership(
    organizationId: string,
    userId: string
  ): Promise<{ role: OrganizationRole }> {
    const [membership] = await this.db
      .select({ role: organizationMembers.role })
      .from(organizationMembers)
      .where(
        and(
          eq(organizationMembers.organizationId, organizationId),
          eq(organizationMembers.userId, userId),
          eq(organizationMembers.status, 'active')
        )
      )
      .limit(1);

    if (!membership) {
      throw new AppError({
        code: ErrorCodes.RESOURCE_NOT_FOUND,
        statusCode: 404,
        message: 'Organization not found.',
      });
    }

    return { role: membership.role as OrganizationRole };
  }

  public async createOrganization(input: {
    userId: string;
    deviceId: string;
    name: string;
    slug: string;
    requestId: string;
  }) {
    const slugNormalized = input.slug.trim().toLowerCase();

    const created = await this.db.transaction(async (tx) => {
      const [org] = await tx
        .insert(organizations)
        .values({
          name: input.name,
          slug: slugNormalized,
          createdByUserId: input.userId,
        })
        .returning();

      if (!org) {
        throw new AppError({
          code: ErrorCodes.INTERNAL_SERVER_ERROR,
          statusCode: 500,
          message: 'Failed to create organization.',
        });
      }

      await tx.insert(organizationMembers).values({
        organizationId: org.id,
        userId: input.userId,
        role: 'owner',
        status: 'active',
      });

      return org;
    });

    await this.auditService.record({
      organizationId: created.id,
      actorUserId: input.userId,
      actorDeviceId: input.deviceId,
      action: 'organization.created',
      targetType: 'organization',
      targetId: created.id,
      requestId: input.requestId,
    });

    return created;
  }

  public async listUserOrganizations(userId: string) {
    return this.db
      .select({
        id: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
        role: organizationMembers.role,
        joinedAt: organizationMembers.joinedAt,
      })
      .from(organizationMembers)
      .innerJoin(organizations, eq(organizationMembers.organizationId, organizations.id))
      .where(and(eq(organizationMembers.userId, userId), eq(organizationMembers.status, 'active')))
      .limit(100);
  }

  public async getOrganizationDetails(organizationId: string, userId: string) {
    const membership = await this.requireMembership(organizationId, userId);
    const [org] = await this.db
      .select({
        id: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
        createdAt: organizations.createdAt,
      })
      .from(organizations)
      .where(eq(organizations.id, organizationId))
      .limit(1);

    if (!org) {
      throw new AppError({
        code: ErrorCodes.RESOURCE_NOT_FOUND,
        statusCode: 404,
        message: 'Organization not found.',
      });
    }

    return { ...org, currentUserRole: membership.role };
  }

  public async listMembers(organizationId: string, userId: string) {
    await this.requireMembership(organizationId, userId);
    return this.db
      .select({
        userId: users.id,
        displayName: users.displayName,
        email: users.email,
        role: organizationMembers.role,
        joinedAt: organizationMembers.joinedAt,
      })
      .from(organizationMembers)
      .innerJoin(users, eq(organizationMembers.userId, users.id))
      .where(
        and(
          eq(organizationMembers.organizationId, organizationId),
          eq(organizationMembers.status, 'active')
        )
      )
      .limit(200);
  }

  public async inviteMember(input: {
    organizationId: string;
    actorUserId: string;
    actorDeviceId: string;
    email: string;
    role: 'admin' | 'member';
    requestId: string;
  }) {
    const actor = await this.requireMembership(input.organizationId, input.actorUserId);
    if (!canManageOrgMembers(actor.role)) {
      throw new AppError({
        code: ErrorCodes.FORBIDDEN,
        statusCode: 403,
        message: 'Insufficient permissions to invite members.',
      });
    }

    const emailNormalized = normalizeEmail(input.email);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const [invitation] = await this.db
      .insert(organizationInvitations)
      .values({
        organizationId: input.organizationId,
        invitedEmailNormalized: emailNormalized,
        role: input.role,
        invitedByUserId: input.actorUserId,
        expiresAt,
      })
      .returning();

    await this.auditService.record({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorDeviceId: input.actorDeviceId,
      action: 'organization.member_invited',
      targetType: 'organization_invitation',
      targetId: invitation?.id ?? null,
      metadata: { role: input.role },
      requestId: input.requestId,
    });

    return invitation;
  }

  public async respondToInvitation(input: {
    invitationId: string;
    userId: string;
    deviceId: string;
    accept: boolean;
    requestId: string;
  }) {
    const [user] = await this.db
      .select({ emailNormalized: users.emailNormalized })
      .from(users)
      .where(eq(users.id, input.userId))
      .limit(1);

    if (!user) {
      throw new AppError({
        code: ErrorCodes.UNAUTHORIZED,
        statusCode: 401,
        message: 'User not found.',
      });
    }

    const [invite] = await this.db
      .select()
      .from(organizationInvitations)
      .where(
        and(
          eq(organizationInvitations.id, input.invitationId),
          eq(organizationInvitations.invitedEmailNormalized, user.emailNormalized),
          eq(organizationInvitations.status, 'pending')
        )
      )
      .limit(1);

    if (!invite || invite.expiresAt <= new Date()) {
      throw new AppError({
        code: ErrorCodes.RESOURCE_NOT_FOUND,
        statusCode: 404,
        message: 'Pending invitation not found or expired.',
      });
    }

    await this.db.transaction(async (tx) => {
      await tx
        .update(organizationInvitations)
        .set({ status: input.accept ? 'accepted' : 'declined' })
        .where(eq(organizationInvitations.id, invite.id));

      if (input.accept) {
        await tx
          .insert(organizationMembers)
          .values({
            organizationId: invite.organizationId,
            userId: input.userId,
            role: invite.role,
            status: 'active',
          })
          .onConflictDoNothing();
      }
    });

    await this.auditService.record({
      organizationId: invite.organizationId,
      actorUserId: input.userId,
      actorDeviceId: input.deviceId,
      action: input.accept ? 'organization.invite_accepted' : 'organization.invite_declined',
      targetType: 'organization_invitation',
      targetId: invite.id,
      requestId: input.requestId,
    });

    return { status: input.accept ? 'accepted' : 'declined', organizationId: invite.organizationId };
  }

  public async changeMemberRole(input: {
    organizationId: string;
    actorUserId: string;
    actorDeviceId: string;
    targetUserId: string;
    newRole: OrganizationRole;
    requestId: string;
  }): Promise<void> {
    const actor = await this.requireMembership(input.organizationId, input.actorUserId);
    if (actor.role !== 'owner') {
      throw new AppError({
        code: ErrorCodes.FORBIDDEN,
        statusCode: 403,
        message: 'Only organization owners may change roles.',
      });
    }

    await this.db.transaction(async (tx) => {
      const [target] = await tx
        .select()
        .from(organizationMembers)
        .where(
          and(
            eq(organizationMembers.organizationId, input.organizationId),
            eq(organizationMembers.userId, input.targetUserId),
            eq(organizationMembers.status, 'active')
          )
        )
        .limit(1);

      if (!target) {
        throw new AppError({
          code: ErrorCodes.RESOURCE_NOT_FOUND,
          statusCode: 404,
          message: 'Active organization member not found.',
        });
      }

      if (target.role === 'owner' && input.newRole !== 'owner') {
        const [{ count }] = (await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(organizationMembers)
          .where(
            and(
              eq(organizationMembers.organizationId, input.organizationId),
              eq(organizationMembers.role, 'owner'),
              eq(organizationMembers.status, 'active')
            )
          )) as [{ count: number }];

        if (count <= 1) {
          throw new AppError({
            code: ErrorCodes.LAST_OWNER_PROTECTED,
            statusCode: 409,
            message: 'Cannot demote the last active owner of the organization.',
          });
        }
      }

      await tx
        .update(organizationMembers)
        .set({ role: input.newRole })
        .where(eq(organizationMembers.id, target.id));
    });

    await this.auditService.record({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorDeviceId: input.actorDeviceId,
      action: 'organization.role_changed',
      targetType: 'user',
      targetId: input.targetUserId,
      metadata: { newRole: input.newRole },
      requestId: input.requestId,
    });
  }

  public async removeMember(input: {
    organizationId: string;
    actorUserId: string;
    actorDeviceId: string;
    targetUserId: string;
    requestId: string;
  }): Promise<void> {
    const actor = await this.requireMembership(input.organizationId, input.actorUserId);
    if (!canManageOrgMembers(actor.role)) {
      throw new AppError({
        code: ErrorCodes.FORBIDDEN,
        statusCode: 403,
        message: 'Insufficient permissions to remove organization members.',
      });
    }

    await this.db.transaction(async (tx) => {
      const [target] = await tx
        .select()
        .from(organizationMembers)
        .where(
          and(
            eq(organizationMembers.organizationId, input.organizationId),
            eq(organizationMembers.userId, input.targetUserId),
            eq(organizationMembers.status, 'active')
          )
        )
        .limit(1);

      if (!target) {
        throw new AppError({
          code: ErrorCodes.RESOURCE_NOT_FOUND,
          statusCode: 404,
          message: 'Active member not found.',
        });
      }

      if (target.role === 'owner' && actor.role !== 'owner') {
        throw new AppError({
          code: ErrorCodes.FORBIDDEN,
          statusCode: 403,
          message: 'Admins cannot remove an organization owner.',
        });
      }

      if (target.role === 'owner') {
        const [{ count }] = (await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(organizationMembers)
          .where(
            and(
              eq(organizationMembers.organizationId, input.organizationId),
              eq(organizationMembers.role, 'owner'),
              eq(organizationMembers.status, 'active')
            )
          )) as [{ count: number }];

        if (count <= 1) {
          throw new AppError({
            code: ErrorCodes.LAST_OWNER_PROTECTED,
            statusCode: 409,
            message: 'Cannot remove the last active owner of the organization.',
          });
        }
      }

      await tx
        .update(organizationMembers)
        .set({ status: 'removed', removedAt: new Date() })
        .where(eq(organizationMembers.id, target.id));
    });

    await this.auditService.record({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      actorDeviceId: input.actorDeviceId,
      action: 'organization.member_removed',
      targetType: 'user',
      targetId: input.targetUserId,
      requestId: input.requestId,
    });
  }
}
