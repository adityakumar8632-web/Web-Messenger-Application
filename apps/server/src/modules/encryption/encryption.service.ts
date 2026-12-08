import { and, asc, eq, gt, sql } from 'drizzle-orm';
import type { AppEnv } from '../../config/env.js';
import { MAX_KEY_PACKAGES_PER_UPLOAD } from '../../config/constants.js';
import type { Database } from '../../infrastructure/database/client.js';
import {
  conversations,
  devices,
  mlsKeyPackages,
  mlsProtocolMessages,
  outboxEvents,
} from '../../infrastructure/database/schema/index.js';
import type { AuditService } from '../audit/audit.service.js';
import type { ConversationMembershipService } from '../conversations/conversation-membership.service.js';
import {
  assertExpectedEpoch,
  assertValidOpaqueMlsBlob,
} from './mls-envelope.validator.js';
import { AppError } from '../../shared/errors/app-error.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';

export interface PublishKeyPackageItem {
  keyPackageRef: string;
  cipherSuite: string;
  keyPackageBlob: string;
  expiresAt: string;
}

export class EncryptionService {
  constructor(
    private readonly env: AppEnv,
    private readonly db: Database,
    private readonly conversationService: ConversationMembershipService,
    private readonly auditService: AuditService
  ) {}

  public async publishKeyPackages(input: {
    userId: string;
    deviceId: string;
    packages: PublishKeyPackageItem[];
    requestId: string;
  }) {
    if (input.packages.length === 0 || input.packages.length > MAX_KEY_PACKAGES_PER_UPLOAD) {
      throw new AppError({
        code: ErrorCodes.VALIDATION_ERROR,
        statusCode: 400,
        message: `Must upload between 1 and ${MAX_KEY_PACKAGES_PER_UPLOAD} key packages.`,
      });
    }

    const now = new Date();
    const values = input.packages.map((pkg) => {
      assertValidOpaqueMlsBlob(pkg.keyPackageBlob, 16_384, 'keyPackageBlob');
      const expiresAt = new Date(pkg.expiresAt);
      if (Number.isNaN(expiresAt.getTime()) || expiresAt <= now) {
        throw new AppError({
          code: ErrorCodes.VALIDATION_ERROR,
          statusCode: 400,
          message: 'KeyPackage expiresAt must be a valid future timestamp.',
        });
      }
      return {
        userId: input.userId,
        deviceId: input.deviceId,
        keyPackageRef: pkg.keyPackageRef,
        cipherSuite: pkg.cipherSuite,
        keyPackageBlob: pkg.keyPackageBlob,
        status: 'available',
        expiresAt,
      };
    });

    const inserted = await this.db
      .insert(mlsKeyPackages)
      .values(values)
      .onConflictDoNothing({ target: mlsKeyPackages.keyPackageRef })
      .returning({
        id: mlsKeyPackages.id,
        keyPackageRef: mlsKeyPackages.keyPackageRef,
        expiresAt: mlsKeyPackages.expiresAt,
      });

    await this.auditService.record({
      actorUserId: input.userId,
      actorDeviceId: input.deviceId,
      action: 'encryption.key_packages_published',
      targetType: 'device',
      targetId: input.deviceId,
      metadata: { count: inserted.length },
      requestId: input.requestId,
    });

    return { publishedCount: inserted.length, keyPackages: inserted };
  }

  public async getAvailableKeyPackageCount(userId: string, deviceId: string): Promise<number> {
    const [{ count }] = (await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(mlsKeyPackages)
      .where(
        and(
          eq(mlsKeyPackages.userId, userId),
          eq(mlsKeyPackages.deviceId, deviceId),
          eq(mlsKeyPackages.status, 'available'),
          gt(mlsKeyPackages.expiresAt, new Date())
        )
      )) as [{ count: number }];

    return count;
  }

  /**
   * Atomically claims a single one-time MLS KeyPackage for a target user/device.
   * The claimant and target must share an active organization membership.
   * SELECT ... FOR UPDATE SKIP LOCKED prevents double-claiming under concurrency.
   */
  public async claimKeyPackage(input: {
    claimantUserId: string;
    claimantDeviceId: string;
    targetUserId: string;
    targetDeviceId?: string;
    requestId: string;
  }) {
    const claimed = await this.db.transaction(async (tx) => {
      // Verify that both users share an active organization.
      const membershipResult = await tx.execute(sql`
        SELECT EXISTS (
          SELECT 1
          FROM organization_members claimant_members
          INNER JOIN organization_members target_members
            ON target_members.organization_id = claimant_members.organization_id
          WHERE claimant_members.user_id = ${input.claimantUserId}
            AND target_members.user_id = ${input.targetUserId}
            AND claimant_members.status = 'active'
            AND target_members.status = 'active'
        ) AS is_authorized
      `);

      const isAuthorized = (
        membershipResult.rows[0] as { is_authorized: boolean } | undefined
      )?.is_authorized ?? false;

      if (!isAuthorized) {
        throw new AppError({
          code: ErrorCodes.FORBIDDEN,
          statusCode: 403,
          message: 'You are not authorized to claim KeyPackages for this user.',
        });
      }

      const deviceCondition = input.targetDeviceId
        ? sql`AND kp.device_id = ${input.targetDeviceId}`
        : sql``;

      const result = await tx.execute(sql`
        SELECT
          kp.id,
          kp.user_id,
          kp.device_id,
          kp.key_package_ref,
          kp.cipher_suite,
          kp.key_package_blob,
          kp.expires_at
        FROM mls_key_packages kp
        INNER JOIN devices d ON d.id = kp.device_id
        WHERE kp.user_id = ${input.targetUserId}
          ${deviceCondition}
          AND kp.status = 'available'
          AND kp.expires_at > NOW()
          AND d.revoked_at IS NULL
          AND EXISTS (
            SELECT 1
            FROM organization_members claimant_members
            INNER JOIN organization_members target_members
              ON target_members.organization_id = claimant_members.organization_id
            WHERE claimant_members.user_id = ${input.claimantUserId}
              AND target_members.user_id = kp.user_id
              AND claimant_members.status = 'active'
              AND target_members.status = 'active'
          )
        ORDER BY kp.created_at ASC
        LIMIT 1
        FOR UPDATE OF kp SKIP LOCKED
      `);

      const row = result.rows[0] as
        | {
            id: string;
            user_id: string;
            device_id: string;
            key_package_ref: string;
            cipher_suite: string;
            key_package_blob: string;
            expires_at: string;
          }
        | undefined;

      if (!row) {
        throw new AppError({
          code: ErrorCodes.KEY_PACKAGE_UNAVAILABLE,
          statusCode: 404,
          message: 'No available one-time MLS KeyPackage found for the target user/device.',
        });
      }

      await tx
        .update(mlsKeyPackages)
        .set({
          status: 'claimed',
          claimedByUserId: input.claimantUserId,
          claimedAt: new Date(),
        })
        .where(eq(mlsKeyPackages.id, row.id));

      return {
        id: row.id,
        userId: row.user_id,
        deviceId: row.device_id,
        keyPackageRef: row.key_package_ref,
        cipherSuite: row.cipher_suite,
        keyPackageBlob: row.key_package_blob,
        expiresAt: row.expires_at,
      };
    });

    await this.auditService.record({
      actorUserId: input.claimantUserId,
      actorDeviceId: input.claimantDeviceId,
      action: 'encryption.key_package_claimed',
      targetType: 'mls_key_package',
      targetId: claimed.id,
      metadata: {
        targetUserId: claimed.userId,
        targetDeviceId: claimed.deviceId,
      },
      requestId: input.requestId,
    });

    return claimed;
  }

  /**
   * Submits an opaque MLS Proposal, Commit (advances epoch), or Welcome message.
   * Commits lock the conversation row and validate expectedEpoch to prevent forked group state.
   */
  public async submitProtocolMessage(input: {
    conversationId: string;
    senderUserId: string;
    senderDeviceId: string;
    messageType: 'proposal' | 'commit' | 'welcome';
    epoch: number;
    payloadBlob: string;
    targetUserId?: string;
    targetDeviceId?: string;
    requestId: string;
  }) {
    const membership = await this.conversationService.requireActiveMember(
      input.conversationId,
      input.senderUserId
    );
    assertValidOpaqueMlsBlob(input.payloadBlob, this.env.MAX_CIPHERTEXT_BYTES, 'payloadBlob');

    if (input.messageType === 'welcome' && (!input.targetUserId || !input.targetDeviceId)) {
      throw new AppError({
        code: ErrorCodes.VALIDATION_ERROR,
        statusCode: 400,
        message: 'Welcome messages require targetUserId and targetDeviceId.',
      });
    }

    const stored = await this.db.transaction(async (tx) => {
      const [conv] = await tx
        .select({ id: conversations.id, mlsEpoch: conversations.mlsEpoch })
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

      if (input.messageType === 'commit') {
        assertExpectedEpoch(conv.mlsEpoch, input.epoch);
        await tx
          .update(conversations)
          .set({ mlsEpoch: conv.mlsEpoch + 1, updatedAt: new Date() })
          .where(eq(conversations.id, conv.id));
      } else if (input.messageType === 'proposal') {
        assertExpectedEpoch(conv.mlsEpoch, input.epoch);
      }

      const [protocolMsg] = await tx
        .insert(mlsProtocolMessages)
        .values({
          conversationId: input.conversationId,
          senderUserId: input.senderUserId,
          senderDeviceId: input.senderDeviceId,
          messageType: input.messageType,
          epoch: input.messageType === 'commit' ? conv.mlsEpoch + 1 : input.epoch,
          targetUserId: input.targetUserId ?? null,
          targetDeviceId: input.targetDeviceId ?? null,
          payloadBlob: input.payloadBlob,
        })
        .returning();

      if (!protocolMsg) {
        throw new AppError({
          code: ErrorCodes.INTERNAL_SERVER_ERROR,
          statusCode: 500,
          message: 'Failed to store MLS protocol message.',
        });
      }

      await tx.insert(outboxEvents).values({
        eventType: 'encryption:protocol-message',
        aggregateType: 'conversation',
        aggregateId: input.conversationId,
        payload: {
          id: protocolMsg.id,
          conversationId: protocolMsg.conversationId,
          senderUserId: protocolMsg.senderUserId,
          senderDeviceId: protocolMsg.senderDeviceId,
          messageType: protocolMsg.messageType,
          epoch: protocolMsg.epoch,
          targetUserId: protocolMsg.targetUserId,
          targetDeviceId: protocolMsg.targetDeviceId,
          payloadBlob: protocolMsg.payloadBlob,
          createdAt: protocolMsg.createdAt.toISOString(),
        },
      });

      return protocolMsg;
    });

    await this.auditService.record({
      organizationId: membership.organizationId,
      actorUserId: input.senderUserId,
      actorDeviceId: input.senderDeviceId,
      action: `encryption.mls_${input.messageType}_submitted`,
      targetType: 'conversation',
      targetId: input.conversationId,
      metadata: { epoch: stored.epoch },
      requestId: input.requestId,
    });

    return stored;
  }

  public async listProtocolMessages(input: {
    conversationId: string;
    userId: string;
    deviceId: string;
    fromEpoch: number;
  }) {
    await this.conversationService.requireActiveMember(input.conversationId, input.userId);

    const rows = await this.db
      .select()
      .from(mlsProtocolMessages)
      .where(
        and(
          eq(mlsProtocolMessages.conversationId, input.conversationId),
          sql`${mlsProtocolMessages.epoch} >= ${input.fromEpoch}`,
          sql`(${mlsProtocolMessages.targetDeviceId} IS NULL OR ${mlsProtocolMessages.targetDeviceId} = ${input.deviceId})`
        )
      )
      .orderBy(asc(mlsProtocolMessages.epoch), asc(mlsProtocolMessages.createdAt))
      .limit(200);

    return rows;
  }

  public async listActiveDeviceIdentitiesForConversation(
    conversationId: string,
    actorUserId: string
  ) {
    await this.conversationService.requireActiveMember(conversationId, actorUserId);

    const result = await this.db.execute(sql`
      SELECT d.id AS device_id, d.user_id, d.device_label, d.identity_public_key, d.signature_algorithm
      FROM devices d
      INNER JOIN conversation_members cm ON cm.user_id = d.user_id
      WHERE cm.conversation_id = ${conversationId}
        AND cm.status = 'active'
        AND d.revoked_at IS NULL
    `);

    return result.rows;
  }
}
