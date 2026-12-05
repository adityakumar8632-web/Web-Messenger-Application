import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { AppEnv } from '../../config/env.js';
import type { Database } from '../../infrastructure/database/client.js';
import { attachments } from '../../infrastructure/database/schema/index.js';
import type { ObjectStorageAdapter } from '../../infrastructure/storage/object-storage.adapter.js';
import type { AuditService } from '../audit/audit.service.js';
import type { ConversationMembershipService } from '../conversations/conversation-membership.service.js';
import { AppError } from '../../shared/errors/app-error.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';

export class AttachmentsService {
  constructor(
    private readonly env: AppEnv,
    private readonly db: Database,
    private readonly storage: ObjectStorageAdapter,
    private readonly conversationService: ConversationMembershipService,
    private readonly auditService: AuditService
  ) {}

  /**
   * Issues a short-lived signed PUT URL for a client-encrypted attachment blob.
   * Never accepts or stores plaintext filenames, MIME types, or decryption keys.
   */
  public async requestUpload(input: {
    conversationId: string;
    userId: string;
    deviceId: string;
    ciphertextSizeBytes: number;
    ciphertextSha256: string;
    requestId: string;
  }) {
    const membership = await this.conversationService.requireActiveMember(
      input.conversationId,
      input.userId
    );

    if (input.ciphertextSizeBytes > this.env.MAX_ATTACHMENT_BYTES) {
      throw new AppError({
        code: ErrorCodes.ATTACHMENT_SIZE_EXCEEDED,
        statusCode: 413,
        message: `Encrypted attachment exceeds maximum limit of ${this.env.MAX_ATTACHMENT_BYTES} bytes.`,
      });
    }

    const storageKey = `org/${membership.organizationId}/conv/${input.conversationId}/${crypto.randomUUID()}.enc`;

    const [record] = await this.db
      .insert(attachments)
      .values({
        organizationId: membership.organizationId,
        conversationId: input.conversationId,
        uploaderUserId: input.userId,
        storageKey,
        ciphertextSizeBytes: input.ciphertextSizeBytes,
        ciphertextSha256: input.ciphertextSha256.toLowerCase(),
        status: 'pending_upload',
      })
      .returning();

    if (!record) {
      throw new AppError({
        code: ErrorCodes.INTERNAL_SERVER_ERROR,
        statusCode: 500,
        message: 'Failed to create attachment record.',
      });
    }

    const uploadUrl = await this.storage.createSignedUploadUrl({
      storageKey,
      contentLength: input.ciphertextSizeBytes,
      expiresInSeconds: this.env.SIGNED_URL_TTL_SECONDS,
    });

    return {
      attachmentId: record.id,
      uploadUrl,
      expiresInSeconds: this.env.SIGNED_URL_TTL_SECONDS,
      requiredHeaders: { 'content-type': 'application/octet-stream' },
    };
  }

  public async completeUpload(input: {
    attachmentId: string;
    userId: string;
  }) {
    const [record] = await this.db
      .select()
      .from(attachments)
      .where(
        and(
          eq(attachments.id, input.attachmentId),
          eq(attachments.uploaderUserId, input.userId),
          eq(attachments.status, 'pending_upload')
        )
      )
      .limit(1);

    if (!record) {
      throw new AppError({
        code: ErrorCodes.RESOURCE_NOT_FOUND,
        statusCode: 404,
        message: 'Pending attachment not found.',
      });
    }

    const head = await this.storage.headObject(record.storageKey);
    if (!head.exists) {
      throw new AppError({
        code: ErrorCodes.ATTACHMENT_NOT_READY,
        statusCode: 409,
        message: 'Encrypted blob has not been uploaded to object storage yet.',
      });
    }

    if (head.contentLength !== null && head.contentLength !== record.ciphertextSizeBytes) {
      throw new AppError({
        code: ErrorCodes.VALIDATION_ERROR,
        statusCode: 400,
        message: 'Uploaded ciphertext size does not match declared size.',
      });
    }

    const [updated] = await this.db
      .update(attachments)
      .set({ status: 'uploaded', uploadedAt: new Date() })
      .where(eq(attachments.id, record.id))
      .returning();

    return { attachment: updated };
  }

  public async requestDownload(input: { attachmentId: string; userId: string }) {
    const [record] = await this.db
      .select()
      .from(attachments)
      .where(and(eq(attachments.id, input.attachmentId), eq(attachments.status, 'uploaded')))
      .limit(1);

    if (!record) {
      throw new AppError({
        code: ErrorCodes.RESOURCE_NOT_FOUND,
        statusCode: 404,
        message: 'Attachment not found.',
      });
    }

    // Authorize membership in the attachment's conversation
    await this.conversationService.requireActiveMember(record.conversationId, input.userId);

    const downloadUrl = await this.storage.createSignedDownloadUrl(
      record.storageKey,
      this.env.SIGNED_URL_TTL_SECONDS
    );

    return {
      attachmentId: record.id,
      ciphertextSizeBytes: record.ciphertextSizeBytes,
      ciphertextSha256: record.ciphertextSha256,
      downloadUrl,
      expiresInSeconds: this.env.SIGNED_URL_TTL_SECONDS,
    };
  }

  public async deleteAttachment(input: {
    attachmentId: string;
    userId: string;
    deviceId: string;
    requestId: string;
  }): Promise<void> {
    const [record] = await this.db
      .select()
      .from(attachments)
      .where(eq(attachments.id, input.attachmentId))
      .limit(1);

    if (!record || record.status === 'deleted') {
      throw new AppError({
        code: ErrorCodes.RESOURCE_NOT_FOUND,
        statusCode: 404,
        message: 'Attachment not found.',
      });
    }

    const membership = await this.conversationService.requireActiveMember(
      record.conversationId,
      input.userId
    );
    const canDelete =
      record.uploaderUserId === input.userId ||
      membership.role === 'owner' ||
      membership.role === 'admin';

    if (!canDelete) {
      throw new AppError({
        code: ErrorCodes.FORBIDDEN,
        statusCode: 403,
        message: 'Insufficient permissions to delete this attachment.',
      });
    }

    await this.storage.deleteObject(record.storageKey);

    await this.db
      .update(attachments)
      .set({ status: 'deleted', deletedAt: new Date() })
      .where(eq(attachments.id, record.id));

    await this.auditService.record({
      organizationId: record.organizationId,
      actorUserId: input.userId,
      actorDeviceId: input.deviceId,
      action: 'attachment.deleted',
      targetType: 'attachment',
      targetId: record.id,
      requestId: input.requestId,
    });
  }
}
