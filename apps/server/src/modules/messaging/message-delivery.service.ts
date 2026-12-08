import { and, asc, desc, eq, gt, lt, sql } from 'drizzle-orm';
import type { AppEnv } from '../../config/env.js';
import {
  DEFAULT_PAGINATION_LIMIT,
  MAX_PAGINATION_LIMIT,
  MLS_PROTOCOL_VERSION,
} from '../../config/constants.js';
import type { Database } from '../../infrastructure/database/client.js';
import {
  conversations,
  messageReceipts,
  messages,
  outboxEvents,
} from '../../infrastructure/database/schema/index.js';
import type { ConversationMembershipService } from '../conversations/conversation-membership.service.js';
import {
  assertExpectedEpoch,
  assertValidOpaqueMlsBlob,
} from '../encryption/mls-envelope.validator.js';
import { AppError } from '../../shared/errors/app-error.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';

export interface SendMessageInput {
  conversationId: string;
  senderUserId: string;
  senderDeviceId: string;
  clientMessageId: string;
  mlsEpoch: number;
  contentType: 'application' | 'reaction' | 'edit' | 'tombstone';
  ciphertextBlob: string;
  replyToMessageId?: string;
  attachmentIds?: string[];
  clientTimestamp?: string;
}

export class MessageDeliveryService {
  constructor(
    private readonly env: AppEnv,
    private readonly db: Database,
    private readonly conversationService: ConversationMembershipService
  ) {}

  /**
   * Durable, idempotent, per-conversation ordered message persistence.
   * Persists the encrypted envelope and transactional outbox event in one transaction.
   */
  public async sendMessage(input: SendMessageInput) {
    await this.conversationService.requireActiveMember(input.conversationId, input.senderUserId);
    assertValidOpaqueMlsBlob(input.ciphertextBlob, this.env.MAX_CIPHERTEXT_BYTES, 'ciphertextBlob');

    // Fast-path idempotency check
    const [existing] = await this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.senderDeviceId, input.senderDeviceId),
          eq(messages.clientMessageId, input.clientMessageId)
        )
      )
      .limit(1);

    if (existing) {
      if (existing.conversationId !== input.conversationId) {
        throw new AppError({
          code: ErrorCodes.IDEMPOTENCY_CONFLICT,
          statusCode: 409,
          message: 'Idempotency key already used for a different conversation.',
        });
      }
      return { message: existing, deduplicated: true };
    }

    const persisted = await this.db.transaction(async (tx) => {
      // Lock conversation row to guarantee gap-free monotonic sequence assignment & epoch check
      const [conv] = await tx
        .select({
          id: conversations.id,
          nextSequence: conversations.nextSequence,
          mlsEpoch: conversations.mlsEpoch,
        })
        .from(conversations)
        .where(eq(conversations.id, input.conversationId))
        .for('update');

      if (!conv) {
        throw new AppError({
          code: ErrorCodes.RESOURCE_NOT_FOUND,
          statusCode: 404,
          message: 'Conversation not found.',
        });
      }

      assertExpectedEpoch(conv.mlsEpoch, input.mlsEpoch);

      // Re-check idempotency inside transaction for concurrent retry safety
      const [existingInTx] = await tx
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.senderDeviceId, input.senderDeviceId),
            eq(messages.clientMessageId, input.clientMessageId)
          )
        )
        .limit(1);

      if (existingInTx) {
        return { message: existingInTx, deduplicated: true };
      }

      const assignedSequence = conv.nextSequence + 1;
      const now = new Date();

      await tx
        .update(conversations)
        .set({
          nextSequence: assignedSequence,
          lastMessageAt: now,
          updatedAt: now,
        })
        .where(eq(conversations.id, conv.id));

      const [created] = await tx
        .insert(messages)
        .values({
          conversationId: input.conversationId,
          sequence: assignedSequence,
          senderUserId: input.senderUserId,
          senderDeviceId: input.senderDeviceId,
          clientMessageId: input.clientMessageId,
          protocolVersion: MLS_PROTOCOL_VERSION,
          contentType: input.contentType,
          mlsEpoch: input.mlsEpoch,
          ciphertextBlob: input.ciphertextBlob,
          replyToMessageId: input.replyToMessageId ?? null,
          attachmentIds: input.attachmentIds ?? [],
          clientTimestamp: input.clientTimestamp ? new Date(input.clientTimestamp) : null,
        })
        .returning();

      if (!created) {
        throw new AppError({
          code: ErrorCodes.INTERNAL_SERVER_ERROR,
          statusCode: 500,
          message: 'Failed to persist message.',
        });
      }

      await tx.insert(outboxEvents).values({
        eventType: 'message:created',
        aggregateType: 'conversation',
        aggregateId: input.conversationId,
        payload: {
          id: created.id,
          conversationId: created.conversationId,
          sequence: created.sequence,
          senderUserId: created.senderUserId,
          senderDeviceId: created.senderDeviceId,
          clientMessageId: created.clientMessageId,
          protocolVersion: created.protocolVersion,
          contentType: created.contentType,
          mlsEpoch: created.mlsEpoch,
          ciphertextBlob: created.ciphertextBlob,
          replyToMessageId: created.replyToMessageId,
          attachmentIds: created.attachmentIds,
          createdAt: created.createdAt.toISOString(),
        },
      });

      return { message: created, deduplicated: false };
    });

    return persisted;
  }

  /**
   * Bounded cursor-paginated history using monotonic (conversation_id, sequence).
   */
  public async getHistory(input: {
    conversationId: string;
    userId: string;
    beforeSequence?: number;
    limit?: number;
  }) {
    await this.conversationService.requireActiveMember(input.conversationId, input.userId);
    const limit = Math.min(input.limit ?? DEFAULT_PAGINATION_LIMIT, MAX_PAGINATION_LIMIT);

    const conditions = [eq(messages.conversationId, input.conversationId)];
    if (input.beforeSequence !== undefined) {
      conditions.push(lt(messages.sequence, input.beforeSequence));
    }

    const rows = await this.db
      .select()
      .from(messages)
      .where(and(...conditions))
      .orderBy(desc(messages.sequence))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? page[page.length - 1]?.sequence ?? null : null;

    return { messages: page, hasMore, nextCursor };
  }

  /**
   * Reconnect/offline catch-up synchronization returning messages strictly after `afterSequence`.
   */
  public async syncAfterSequence(input: {
    conversationId: string;
    userId: string;
    afterSequence: number;
    limit?: number;
  }) {
    await this.conversationService.requireActiveMember(input.conversationId, input.userId);
    const limit = Math.min(input.limit ?? DEFAULT_PAGINATION_LIMIT, MAX_PAGINATION_LIMIT);

    const rows = await this.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, input.conversationId),
          gt(messages.sequence, input.afterSequence)
        )
      )
      .orderBy(asc(messages.sequence))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const nextAfterSequence = page[page.length - 1]?.sequence ?? input.afterSequence;

    return { messages: page, hasMore, nextAfterSequence };
  }

  public async getMessageById(conversationId: string, messageId: string, userId: string) {
    await this.conversationService.requireActiveMember(conversationId, userId);

    const [msg] = await this.db
      .select()
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.conversationId, conversationId)))
      .limit(1);

    if (!msg) {
      throw new AppError({
        code: ErrorCodes.RESOURCE_NOT_FOUND,
        statusCode: 404,
        message: 'Message not found.',
      });
    }

    return msg;
  }

  public async recordReceipt(input: {
    conversationId: string;
    messageId: string;
    userId: string;
    status: 'delivered' | 'read';
  }) {
    await this.conversationService.requireActiveMember(input.conversationId, input.userId);

    const now = new Date();
    await this.db.transaction(async (tx) => {

      // Ensure the message belongs to the conversation supplied by the requester.
      const [message] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.id, input.messageId),
            eq(messages.conversationId, input.conversationId)
          )
        )
        .limit(1);

      if (!message) {
        throw new AppError({
          code: ErrorCodes.RESOURCE_NOT_FOUND,
          statusCode: 404,
          message: 'Message not found in this conversation.',
        });
      }

      await tx
        .insert(messageReceipts)
        .values({
          conversationId: input.conversationId,
          messageId: input.messageId,
          userId: input.userId,
          status: input.status,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [messageReceipts.messageId, messageReceipts.userId],
          set: {
            status: sql`CASE WHEN ${messageReceipts.status} = 'read' THEN 'read' ELSE ${input.status} END`,
            updatedAt: now,
          },
        });

      await tx.insert(outboxEvents).values({
        eventType: 'message:receipt-updated',
        aggregateType: 'conversation',
        aggregateId: input.conversationId,
        payload: {
          conversationId: input.conversationId,
          messageId: input.messageId,
          userId: input.userId,
          status: input.status,
          updatedAt: now.toISOString(),
        },
      });
    });

    return { updated: true };
  }
}
