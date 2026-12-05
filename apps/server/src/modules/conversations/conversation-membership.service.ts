import crypto from 'node:crypto';
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import {
  DEFAULT_PAGINATION_LIMIT,
  MAX_ACTIVE_GROUP_MEMBERS,
  MAX_PAGINATION_LIMIT,
} from '../../config/constants.js';
import type { Database } from '../../infrastructure/database/client.js';
import {
  conversationInvitations,
  conversationMembers,
  conversations,
  organizationMembers,
  outboxEvents,
  users,
} from '../../infrastructure/database/schema/index.js';
import type { AuditService } from '../audit/audit.service.js';
import type { OrganizationsService } from '../organizations/organizations.service.js';
import { AppError } from '../../shared/errors/app-error.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';

export type ConversationRole = 'owner' | 'admin' | 'member';

export function assertCapacityAvailable(activeCount: number, maxMembers: number): void {
  const effectiveMax = Math.min(maxMembers, MAX_ACTIVE_GROUP_MEMBERS);
  if (activeCount >= effectiveMax) {
    throw new AppError({
      code: ErrorCodes.CONVERSATION_MEMBER_LIMIT_REACHED,
      statusCode: 409,
      message: 'This conversation has reached its maximum active member limit of 100.',
    });
  }
}

export function canManageConversationMembers(role: ConversationRole): boolean {
  return role === 'owner' || role === 'admin';
}

export class ConversationMembershipService {
  constructor(
    private readonly db: Database,
    private readonly organizationsService: OrganizationsService,
    private readonly auditService: AuditService,
    private readonly onMemberEvicted?: (conversationId: string, userId: string) => void
  ) {}

  public async requireActiveMember(conversationId: string, userId: string) {
    const [row] = await this.db
      .select({
        conversationId: conversations.id,
        organizationId: conversations.organizationId,
        type: conversations.type,
        mlsEpoch: conversations.mlsEpoch,
        mlsGroupId: conversations.mlsGroupId,
        role: conversationMembers.role,
      })
      .from(conversationMembers)
      .innerJoin(conversations, eq(conversationMembers.conversationId, conversations.id))
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, userId),
          eq(conversationMembers.status, 'active')
        )
      )
      .limit(1);

    if (!row) {
      throw new AppError({
        code: ErrorCodes.RESOURCE_NOT_FOUND,
        statusCode: 404,
        message: 'Conversation not found.',
      });
    }

    return {
      ...row,
      role: row.role as ConversationRole,
    };
  }

  public async createConversation(input: {
    organizationId: string;
    creatorUserId: string;
    creatorDeviceId: string;
    type: 'direct' | 'group';
    title?: string;
    initialMemberUserIds: string[];
    mlsGroupId?: string;
    requestId: string;
  }) {
    await this.organizationsService.requireMembership(input.organizationId, input.creatorUserId);

    const uniqueMemberIds = Array.from(
      new Set([input.creatorUserId, ...input.initialMemberUserIds])
    );

    const maxAllowed = input.type === 'direct' ? 2 : MAX_ACTIVE_GROUP_MEMBERS;
    if (uniqueMemberIds.length > maxAllowed) {
      throw new AppError({
        code: ErrorCodes.CONVERSATION_MEMBER_LIMIT_REACHED,
        statusCode: 409,
        message: `Conversation cannot exceed ${maxAllowed} active members.`,
      });
    }

    // Verify every initial member belongs to the same organization (multi-tenant isolation)
    const orgMembers = await this.db
      .select({ userId: organizationMembers.userId })
      .from(organizationMembers)
      .where(
        and(
          eq(organizationMembers.organizationId, input.organizationId),
          inArray(organizationMembers.userId, uniqueMemberIds),
          eq(organizationMembers.status, 'active')
        )
      );

    if (orgMembers.length !== uniqueMemberIds.length) {
      throw new AppError({
        code: ErrorCodes.FORBIDDEN,
        statusCode: 403,
        message: 'All conversation members must be active members of the organization.',
      });
    }

    const mlsGroupId = input.mlsGroupId ?? crypto.randomBytes(32).toString('base64url');

    const created = await this.db.transaction(async (tx) => {
      const [conversation] = await tx
        .insert(conversations)
        .values({
          organizationId: input.organizationId,
          type: input.type,
          title: input.title ?? null,
          createdByUserId: input.creatorUserId,
          maxMembers: maxAllowed,
          mlsGroupId,
          mlsEpoch: 0,
        })
        .returning();

      if (!conversation) {
        throw new AppError({
          code: ErrorCodes.INTERNAL_SERVER_ERROR,
          statusCode: 500,
          message: 'Failed to create conversation.',
        });
      }

      await tx.insert(conversationMembers).values(
        uniqueMemberIds.map((uid) => ({
          conversationId: conversation.id,
          userId: uid,
          role: uid === input.creatorUserId ? 'owner' : 'member',
          status: 'active',
          joinedEpoch: 0,
        }))
      );

      return conversation;
    });

    await this.auditService.record({
      organizationId: input.organizationId,
      actorUserId: input.creatorUserId,
      actorDeviceId: input.creatorDeviceId,
      action: 'conversation.created',
      targetType: 'conversation',
      targetId: created.id,
      metadata: { type: input.type, initialMemberCount: uniqueMemberIds.length },
      requestId: input.requestId,
    });

    return created;
  }

  public async listUserConversations(input: {
    userId: string;
    organizationId?: string;
    cursorUpdatedAt?: string;
    limit?: number;
  }) {
    const limit = Math.min(input.limit ?? DEFAULT_PAGINATION_LIMIT, MAX_PAGINATION_LIMIT);

    const conditions = [
      eq(conversationMembers.userId, input.userId),
      eq(conversationMembers.status, 'active'),
    ];
    if (input.organizationId) {
      conditions.push(eq(conversations.organizationId, input.organizationId));
    }
    if (input.cursorUpdatedAt) {
      conditions.push(lt(conversations.updatedAt, new Date(input.cursorUpdatedAt)));
    }

    const rows = await this.db
      .select({
        id: conversations.id,
        organizationId: conversations.organizationId,
        type: conversations.type,
        title: conversations.title,
        mlsGroupId: conversations.mlsGroupId,
        mlsEpoch: conversations.mlsEpoch,
        lastMessageAt: conversations.lastMessageAt,
        updatedAt: conversations.updatedAt,
        role: conversationMembers.role,
      })
      .from(conversationMembers)
      .innerJoin(conversations, eq(conversationMembers.conversationId, conversations.id))
      .where(and(...conditions))
      .orderBy(desc(conversations.updatedAt))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? items[items.length - 1]?.updatedAt.toISOString() ?? null : null;

    return { conversations: items, hasMore, nextCursor };
  }

  public async listActiveMembers(conversationId: string, actorUserId: string) {
    await this.requireActiveMember(conversationId, actorUserId);

    return this.db
      .select({
        userId: users.id,
        displayName: users.displayName,
        role: conversationMembers.role,
        joinedEpoch: conversationMembers.joinedEpoch,
        joinedAt: conversationMembers.joinedAt,
      })
      .from(conversationMembers)
      .innerJoin(users, eq(conversationMembers.userId, users.id))
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.status, 'active')
        )
      )
      .limit(MAX_ACTIVE_GROUP_MEMBERS);
  }

  /**
   * Race-condition-safe member addition.
   * Locks the conversation row (`FOR UPDATE`), recounts active members, enforces <= 100,
   * inserts the member, and writes an outbox event in a single transaction.
   */
  public async addMember(input: {
    conversationId: string;
    actorUserId: string;
    actorDeviceId: string;
    targetUserId: string;
    role?: 'admin' | 'member';
    requestId: string;
  }) {
    const actor = await this.requireActiveMember(input.conversationId, input.actorUserId);
    if (!canManageConversationMembers(actor.role)) {
      throw new AppError({
        code: ErrorCodes.FORBIDDEN,
        statusCode: 403,
        message: 'Only conversation owners or admins can add members.',
      });
    }

    // Ensure target user belongs to the same organization
    await this.organizationsService.requireMembership(actor.organizationId, input.targetUserId);

    const added = await this.db.transaction(async (tx) => {
      // Lock conversation row to serialize concurrent joins at the 100-member boundary
      const lockedRows = await tx
        .select({
          id: conversations.id,
          type: conversations.type,
          maxMembers: conversations.maxMembers,
          mlsEpoch: conversations.mlsEpoch,
        })
        .from(conversations)
        .where(eq(conversations.id, input.conversationId))
        .for('update');

      const conv = lockedRows[0];
      if (!conv) {
        throw new AppError({
          code: ErrorCodes.RESOURCE_NOT_FOUND,
          statusCode: 404,
          message: 'Conversation not found.',
        });
      }

      if (conv.type === 'direct') {
        throw new AppError({
          code: ErrorCodes.FORBIDDEN,
          statusCode: 403,
          message: 'Cannot add members to a direct conversation.',
        });
      }

      const [existing] = await tx
        .select({ id: conversationMembers.id })
        .from(conversationMembers)
        .where(
          and(
            eq(conversationMembers.conversationId, input.conversationId),
            eq(conversationMembers.userId, input.targetUserId),
            eq(conversationMembers.status, 'active')
          )
        )
        .limit(1);

      if (existing) {
        throw new AppError({
          code: ErrorCodes.CONFLICT,
          statusCode: 409,
          message: 'User is already an active member of this conversation.',
        });
      }

      const [{ activeCount }] = (await tx
        .select({ activeCount: sql<number>`count(*)::int` })
        .from(conversationMembers)
        .where(
          and(
            eq(conversationMembers.conversationId, input.conversationId),
            eq(conversationMembers.status, 'active')
          )
        )) as [{ activeCount: number }];

      assertCapacityAvailable(activeCount, conv.maxMembers);

      const [member] = await tx
        .insert(conversationMembers)
        .values({
          conversationId: input.conversationId,
          userId: input.targetUserId,
          role: input.role ?? 'member',
          status: 'active',
          joinedEpoch: conv.mlsEpoch,
        })
        .returning();

      await tx.insert(outboxEvents).values({
        eventType: 'conversation:member-added',
        aggregateType: 'conversation',
        aggregateId: input.conversationId,
        payload: {
          conversationId: input.conversationId,
          userId: input.targetUserId,
          role: input.role ?? 'member',
          addedByUserId: input.actorUserId,
          mlsEpoch: conv.mlsEpoch,
        },
      });

      return member;
    });

    await this.auditService.record({
      organizationId: actor.organizationId,
      actorUserId: input.actorUserId,
      actorDeviceId: input.actorDeviceId,
      action: 'conversation.member_added',
      targetType: 'conversation',
      targetId: input.conversationId,
      metadata: { targetUserId: input.targetUserId },
      requestId: input.requestId,
    });

    return added;
  }

  /**
   * Pending invitations do not consume an active member slot.
   * Acceptance atomically locks the conversation and re-checks the 100-member limit.
   */
  public async createInvitation(input: {
    conversationId: string;
    actorUserId: string;
    actorDeviceId: string;
    targetUserId: string;
    requestId: string;
  }) {
    const actor = await this.requireActiveMember(input.conversationId, input.actorUserId);
    if (!canManageConversationMembers(actor.role)) {
      throw new AppError({
        code: ErrorCodes.FORBIDDEN,
        statusCode: 403,
        message: 'Insufficient permissions to invite members.',
      });
    }

    await this.organizationsService.requireMembership(actor.organizationId, input.targetUserId);

    const [invite] = await this.db
      .insert(conversationInvitations)
      .values({
        conversationId: input.conversationId,
        invitedUserId: input.targetUserId,
        invitedByUserId: input.actorUserId,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      })
      .returning();

    return invite;
  }

  public async acceptInvitation(input: {
    invitationId: string;
    userId: string;
    deviceId: string;
    requestId: string;
  }) {
    const [invite] = await this.db
      .select()
      .from(conversationInvitations)
      .where(
        and(
          eq(conversationInvitations.id, input.invitationId),
          eq(conversationInvitations.invitedUserId, input.userId),
          eq(conversationInvitations.status, 'pending')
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

    return this.db.transaction(async (tx) => {
      const [conv] = await tx
        .select({
          id: conversations.id,
          maxMembers: conversations.maxMembers,
          mlsEpoch: conversations.mlsEpoch,
        })
        .from(conversations)
        .where(eq(conversations.id, invite.conversationId))
        .for('update');

      if (!conv) {
        throw new AppError({
          code: ErrorCodes.RESOURCE_NOT_FOUND,
          statusCode: 404,
          message: 'Conversation not found.',
        });
      }

      const [{ activeCount }] = (await tx
        .select({ activeCount: sql<number>`count(*)::int` })
        .from(conversationMembers)
        .where(
          and(
            eq(conversationMembers.conversationId, invite.conversationId),
            eq(conversationMembers.status, 'active')
          )
        )) as [{ activeCount: number }];

      assertCapacityAvailable(activeCount, conv.maxMembers);

      await tx
        .update(conversationInvitations)
        .set({ status: 'accepted' })
        .where(eq(conversationInvitations.id, invite.id));

      const [member] = await tx
        .insert(conversationMembers)
        .values({
          conversationId: invite.conversationId,
          userId: input.userId,
          role: 'member',
          status: 'active',
          joinedEpoch: conv.mlsEpoch,
        })
        .returning();

      await tx.insert(outboxEvents).values({
        eventType: 'conversation:member-added',
        aggregateType: 'conversation',
        aggregateId: invite.conversationId,
        payload: {
          conversationId: invite.conversationId,
          userId: input.userId,
          role: 'member',
          mlsEpoch: conv.mlsEpoch,
        },
      });

      return member;
    });
  }

  public async removeMember(input: {
    conversationId: string;
    actorUserId: string;
    actorDeviceId: string;
    targetUserId: string;
    requestId: string;
  }): Promise<void> {
    const actor = await this.requireActiveMember(input.conversationId, input.actorUserId);
    const isSelfLeave = input.actorUserId === input.targetUserId;

    if (!isSelfLeave && !canManageConversationMembers(actor.role)) {
      throw new AppError({
        code: ErrorCodes.FORBIDDEN,
        statusCode: 403,
        message: 'Insufficient permissions to remove members.',
      });
    }

    await this.db.transaction(async (tx) => {
      const [target] = await tx
        .select()
        .from(conversationMembers)
        .where(
          and(
            eq(conversationMembers.conversationId, input.conversationId),
            eq(conversationMembers.userId, input.targetUserId),
            eq(conversationMembers.status, 'active')
          )
        )
        .limit(1);

      if (!target) {
        throw new AppError({
          code: ErrorCodes.RESOURCE_NOT_FOUND,
          statusCode: 404,
          message: 'Active member not found in conversation.',
        });
      }

      if (!isSelfLeave && target.role === 'owner' && actor.role !== 'owner') {
        throw new AppError({
          code: ErrorCodes.FORBIDDEN,
          statusCode: 403,
          message: 'Admins cannot remove a conversation owner.',
        });
      }

      if (target.role === 'owner') {
        const [{ ownerCount }] = (await tx
          .select({ ownerCount: sql<number>`count(*)::int` })
          .from(conversationMembers)
          .where(
            and(
              eq(conversationMembers.conversationId, input.conversationId),
              eq(conversationMembers.role, 'owner'),
              eq(conversationMembers.status, 'active')
            )
          )) as [{ ownerCount: number }];

        if (ownerCount <= 1) {
          throw new AppError({
            code: ErrorCodes.LAST_OWNER_PROTECTED,
            statusCode: 409,
            message: 'Transfer ownership before leaving or removing the last owner.',
          });
        }
      }

      await tx
        .update(conversationMembers)
        .set({
          status: isSelfLeave ? 'left' : 'removed',
          leftAt: new Date(),
        })
        .where(eq(conversationMembers.id, target.id));

      await tx.insert(outboxEvents).values({
        eventType: 'conversation:member-removed',
        aggregateType: 'conversation',
        aggregateId: input.conversationId,
        payload: {
          conversationId: input.conversationId,
          userId: input.targetUserId,
          removedByUserId: input.actorUserId,
          reason: isSelfLeave ? 'left' : 'removed',
        },
      });
    });

    this.onMemberEvicted?.(input.conversationId, input.targetUserId);

    await this.auditService.record({
      organizationId: actor.organizationId,
      actorUserId: input.actorUserId,
      actorDeviceId: input.actorDeviceId,
      action: isSelfLeave ? 'conversation.member_left' : 'conversation.member_removed',
      targetType: 'conversation',
      targetId: input.conversationId,
      metadata: { targetUserId: input.targetUserId },
      requestId: input.requestId,
    });
  }

  public async transferOwnership(input: {
    conversationId: string;
    actorUserId: string;
    actorDeviceId: string;
    newOwnerUserId: string;
    requestId: string;
  }): Promise<void> {
    const actor = await this.requireActiveMember(input.conversationId, input.actorUserId);
    if (actor.role !== 'owner') {
      throw new AppError({
        code: ErrorCodes.FORBIDDEN,
        statusCode: 403,
        message: 'Only an owner can transfer conversation ownership.',
      });
    }

    await this.db.transaction(async (tx) => {
      const [target] = await tx
        .select()
        .from(conversationMembers)
        .where(
          and(
            eq(conversationMembers.conversationId, input.conversationId),
            eq(conversationMembers.userId, input.newOwnerUserId),
            eq(conversationMembers.status, 'active')
          )
        )
        .limit(1);

      if (!target) {
        throw new AppError({
          code: ErrorCodes.RESOURCE_NOT_FOUND,
          statusCode: 404,
          message: 'Target user must be an active member of the conversation.',
        });
      }

      await tx
        .update(conversationMembers)
        .set({ role: 'owner' })
        .where(eq(conversationMembers.id, target.id));

      await tx
        .update(conversationMembers)
        .set({ role: 'admin' })
        .where(
          and(
            eq(conversationMembers.conversationId, input.conversationId),
            eq(conversationMembers.userId, input.actorUserId),
            eq(conversationMembers.status, 'active')
          )
        );
    });

    await this.auditService.record({
      organizationId: actor.organizationId,
      actorUserId: input.actorUserId,
      actorDeviceId: input.actorDeviceId,
      action: 'conversation.ownership_transferred',
      targetType: 'conversation',
      targetId: input.conversationId,
      metadata: { newOwnerUserId: input.newOwnerUserId },
      requestId: input.requestId,
    });
  }
}
