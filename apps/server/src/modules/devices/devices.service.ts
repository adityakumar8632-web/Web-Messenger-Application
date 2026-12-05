import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Database } from '../../infrastructure/database/client.js';
import {
  devices,
  mlsKeyPackages,
  sessions,
} from '../../infrastructure/database/schema/index.js';
import type { AuditService } from '../audit/audit.service.js';
import { AppError } from '../../shared/errors/app-error.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';

export class DevicesService {
  constructor(
    private readonly db: Database,
    private readonly auditService: AuditService,
    private readonly onDeviceRevoked?: (deviceId: string) => void
  ) {}

  public async listUserDevices(userId: string) {
    return this.db
      .select({
        id: devices.id,
        deviceLabel: devices.deviceLabel,
        identityPublicKey: devices.identityPublicKey,
        signatureAlgorithm: devices.signatureAlgorithm,
        revokedAt: devices.revokedAt,
        lastSeenAt: devices.lastSeenAt,
        createdAt: devices.createdAt,
      })
      .from(devices)
      .where(eq(devices.userId, userId))
      .orderBy(desc(devices.createdAt))
      .limit(50);
  }

  public async registerDevice(input: {
    userId: string;
    deviceLabel: string;
    identityPublicKey: string;
    signatureAlgorithm: 'ed25519' | 'p256';
    requestId: string;
  }) {
    const [created] = await this.db
      .insert(devices)
      .values({
        userId: input.userId,
        deviceLabel: input.deviceLabel,
        identityPublicKey: input.identityPublicKey,
        signatureAlgorithm: input.signatureAlgorithm,
      })
      .returning({
        id: devices.id,
        deviceLabel: devices.deviceLabel,
        identityPublicKey: devices.identityPublicKey,
        signatureAlgorithm: devices.signatureAlgorithm,
        createdAt: devices.createdAt,
      });

    if (!created) {
      throw new AppError({
        code: ErrorCodes.INTERNAL_SERVER_ERROR,
        statusCode: 500,
        message: 'Unable to register device.',
      });
    }

    await this.auditService.record({
      actorUserId: input.userId,
      actorDeviceId: created.id,
      action: 'device.registered',
      targetType: 'device',
      targetId: created.id,
      requestId: input.requestId,
    });

    return created;
  }

  public async revokeDevice(input: {
    userId: string;
    actorDeviceId: string;
    targetDeviceId: string;
    requestId: string;
  }): Promise<void> {
    const now = new Date();
    const updated = await this.db.transaction(async (tx) => {
      const [revoked] = await tx
        .update(devices)
        .set({ revokedAt: now })
        .where(
          and(
            eq(devices.id, input.targetDeviceId),
            eq(devices.userId, input.userId),
            isNull(devices.revokedAt)
          )
        )
        .returning({ id: devices.id });

      if (!revoked) {
        return null;
      }

      await tx
        .update(sessions)
        .set({ revokedAt: now })
        .where(and(eq(sessions.deviceId, input.targetDeviceId), isNull(sessions.revokedAt)));

      await tx
        .update(mlsKeyPackages)
        .set({ status: 'revoked' })
        .where(
          and(
            eq(mlsKeyPackages.deviceId, input.targetDeviceId),
            eq(mlsKeyPackages.status, 'available')
          )
        );

      return revoked;
    });

    if (!updated) {
      throw new AppError({
        code: ErrorCodes.RESOURCE_NOT_FOUND,
        statusCode: 404,
        message: 'Active device not found.',
      });
    }

    this.onDeviceRevoked?.(input.targetDeviceId);

    await this.auditService.record({
      actorUserId: input.userId,
      actorDeviceId: input.actorDeviceId,
      action: 'device.revoked',
      targetType: 'device',
      targetId: input.targetDeviceId,
      requestId: input.requestId,
    });
  }
}
