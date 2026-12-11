import crypto from 'node:crypto';
import argon2 from 'argon2';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import type { AppEnv } from '../../config/env.js';
import type { Database } from '../../infrastructure/database/client.js';
import {
  devices,
  sessions,
  users,
  verificationTokens,
} from '../../infrastructure/database/schema/index.js';
import type { EmailProvider } from '../../infrastructure/email/email.provider.js';
import type { AuditService } from '../audit/audit.service.js';
import type { TokenService } from './token.service.js';
import type { LoginInput, RegisterInput } from './auth.schemas.js';
import { AppError } from '../../shared/errors/app-error.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';
import {
  generateOpaqueToken,
  normalizeEmail,
  sha256Hex,
} from '../../shared/utils/crypto-tokens.js';

const ARGON2_OPTIONS: argon2.Options = {
  type: argon2.argon2id,
  memoryCost: 65_536, // 64 MiB
  timeCost: 3,
  parallelism: 1,
};

// Dummy Argon2id hash to equalize timing when account is not found
const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$c29tZXNhbHR2YWx1ZTEyMw$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export interface AuthSessionResult {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    email: string;
    displayName: string;
    emailVerified: boolean;
  };
  device: {
    id: string;
    deviceLabel: string;
  };
  sessionId: string;
}

export interface RequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
  requestId: string;
}

export class AuthService {
  constructor(
    private readonly env: AppEnv,
    private readonly db: Database,
    private readonly tokenService: TokenService,
    private readonly emailProvider: EmailProvider,
    private readonly auditService: AuditService
  ) {}

  public async register(input: RegisterInput, meta: RequestMeta): Promise<AuthSessionResult> {
    const emailNormalized = normalizeEmail(input.email);

    const existing = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.emailNormalized, emailNormalized))
      .limit(1);

    if (existing.length > 0) {
      throw new AppError({
        code: ErrorCodes.EMAIL_ALREADY_REGISTERED,
        statusCode: 409,
        message: 'Unable to complete registration with the provided details.',
      });
    }

    const passwordHash = await argon2.hash(input.password, ARGON2_OPTIONS);
    const rawVerifyToken = generateOpaqueToken(32);
    const verifyTokenHash = sha256Hex(rawVerifyToken);
    const rawRefreshToken = generateOpaqueToken(48);
    const refreshTokenHash = sha256Hex(rawRefreshToken);
    const tokenFamilyId = crypto.randomUUID();

    const refreshExpiresAt = new Date(
      Date.now() + this.env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000
    );
    const verifyExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const created = await this.db.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({
          email: input.email.trim(),
          emailNormalized,
          displayName: input.displayName,
          passwordHash,
        })
        .returning();

      if (!user) {
        throw new AppError({
          code: ErrorCodes.INTERNAL_SERVER_ERROR,
          statusCode: 500,
          message: 'Failed to create user record.',
        });
      }

      const [device] = await tx
        .insert(devices)
        .values({
          userId: user.id,
          deviceLabel: input.deviceLabel,
          identityPublicKey: input.identityPublicKey,
          signatureAlgorithm: input.signatureAlgorithm,
        })
        .returning();

      if (!device) {
        throw new AppError({
          code: ErrorCodes.INTERNAL_SERVER_ERROR,
          statusCode: 500,
          message: 'Failed to create device record.',
        });
      }

      const [session] = await tx
        .insert(sessions)
        .values({
          userId: user.id,
          deviceId: device.id,
          tokenFamilyId,
          refreshTokenHash,
          userAgent: meta.userAgent,
          ipAddress: meta.ipAddress,
          expiresAt: refreshExpiresAt,
        })
        .returning();

      if (!session) {
        throw new AppError({
          code: ErrorCodes.INTERNAL_SERVER_ERROR,
          statusCode: 500,
          message: 'Failed to create session record.',
        });
      }

      await tx.insert(verificationTokens).values({
        userId: user.id,
        purpose: 'email_verify',
        tokenHash: verifyTokenHash,
        expiresAt: verifyExpiresAt,
      });

      return { user, device, session };
    });

    await this.emailProvider.send({
      to: created.user.email,
      subject: 'Verify your Secure Business Group Chat account',
      actionUrl: `${this.env.APP_ORIGIN}/verify-email?token=${encodeURIComponent(rawVerifyToken)}`,
      template: 'email_verification',
    });

    await this.auditService.record({
      actorUserId: created.user.id,
      actorDeviceId: created.device.id,
      action: 'auth.registered',
      targetType: 'user',
      targetId: created.user.id,
      ipAddress: meta.ipAddress,
      requestId: meta.requestId,
    });

    const accessToken = await this.tokenService.signAccessToken({
      userId: created.user.id,
      deviceId: created.device.id,
      sessionId: created.session.id,
      emailVerified: false,
    });

    return {
      accessToken,
      refreshToken: rawRefreshToken,
      user: {
        id: created.user.id,
        email: created.user.email,
        displayName: created.user.displayName,
        emailVerified: false,
      },
      device: {
        id: created.device.id,
        deviceLabel: created.device.deviceLabel,
      },
      sessionId: created.session.id,
    };
  }
  
public async verifyEmail(rawToken: string, meta: RequestMeta): Promise<void> {
  const tokenHash = sha256Hex(rawToken);
  const now = new Date();

  const [record] = await this.db
    .select()
    .from(verificationTokens)
    .where(
      and(
        eq(verificationTokens.tokenHash, tokenHash),
        eq(verificationTokens.purpose, 'email_verify'),
        isNull(verificationTokens.consumedAt),
        gt(verificationTokens.expiresAt, now)
      )
    )
    .limit(1);

  if (!record) {
    throw new AppError({
      code: ErrorCodes.UNAUTHORIZED,
      statusCode: 400,
      message: 'Verification token is invalid or expired.',
    });
  }

  await this.db.transaction(async (tx) => {
    // Atomically consume the token. Only one request can succeed.
    const [consumed] = await tx
      .update(verificationTokens)
      .set({ consumedAt: now })
      .where(
        and(
          eq(verificationTokens.id, record.id),
          isNull(verificationTokens.consumedAt),
          gt(verificationTokens.expiresAt, now)
        )
      )
      .returning({ id: verificationTokens.id });

    if (!consumed) {
      throw new AppError({
        code: ErrorCodes.UNAUTHORIZED,
        statusCode: 400,
        message: 'Verification token is invalid or expired.',
      });
    }

    await tx
      .update(users)
      .set({ emailVerifiedAt: now, updatedAt: now })
      .where(eq(users.id, record.userId));
  });

    await this.auditService.record({
      actorUserId: record.userId,
      action: 'auth.email_verified',
      targetType: 'user',
      targetId: record.userId,
      ipAddress: meta.ipAddress,
      requestId: meta.requestId,
    });
  }

  public async login(input: LoginInput, meta: RequestMeta): Promise<AuthSessionResult> {
    const emailNormalized = normalizeEmail(input.email);

    const [user] = await this.db
      .select()
      .from(users)
      .where(eq(users.emailNormalized, emailNormalized))
      .limit(1);

    const hashToCheck = user ? user.passwordHash : DUMMY_PASSWORD_HASH;
    let passwordMatches = false;
    try {
      passwordMatches = await argon2.verify(hashToCheck, input.password);
    } catch {
      passwordMatches = false;
    }

    if (!user || !passwordMatches || user.status !== 'active') {
      throw new AppError({
        code: ErrorCodes.INVALID_CREDENTIALS,
        statusCode: 401,
        message: 'Invalid email or password.',
      });
    }

    let deviceRecord: typeof devices.$inferSelect | undefined;

    if (input.deviceId) {
      const [existingDevice] = await this.db
        .select()
        .from(devices)
        .where(
          and(
            eq(devices.id, input.deviceId),
            eq(devices.userId, user.id),
            isNull(devices.revokedAt)
          )
        )
        .limit(1);

      if (!existingDevice) {
        throw new AppError({
          code: ErrorCodes.DEVICE_REVOKED,
          statusCode: 401,
          message: 'Device is unrecognized or revoked.',
        });
      }
      deviceRecord = existingDevice;
    } else {
      if (!input.identityPublicKey) {
        throw new AppError({
          code: ErrorCodes.VALIDATION_ERROR,
          statusCode: 400,
          message: 'identityPublicKey is required when logging in from a new device.',
        });
      }

      const [newDevice] = await this.db
        .insert(devices)
        .values({
          userId: user.id,
          deviceLabel: input.deviceLabel,
          identityPublicKey: input.identityPublicKey,
          signatureAlgorithm: input.signatureAlgorithm,
        })
        .returning();

      deviceRecord = newDevice;
    }

    if (!deviceRecord) {
      throw new AppError({
        code: ErrorCodes.INTERNAL_SERVER_ERROR,
        statusCode: 500,
        message: 'Unable to bind device session.',
      });
    }

    const rawRefreshToken = generateOpaqueToken(48);
    const refreshTokenHash = sha256Hex(rawRefreshToken);
    const tokenFamilyId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + this.env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

    const [session] = await this.db
      .insert(sessions)
      .values({
        userId: user.id,
        deviceId: deviceRecord.id,
        tokenFamilyId,
        refreshTokenHash,
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
        expiresAt,
      })
      .returning();

    if (!session) {
      throw new AppError({
        code: ErrorCodes.INTERNAL_SERVER_ERROR,
        statusCode: 500,
        message: 'Unable to create session.',
      });
    }

    await this.auditService.record({
      actorUserId: user.id,
      actorDeviceId: deviceRecord.id,
      action: 'auth.login',
      targetType: 'session',
      targetId: session.id,
      ipAddress: meta.ipAddress,
      requestId: meta.requestId,
    });

    const emailVerified = user.emailVerifiedAt !== null;
    const accessToken = await this.tokenService.signAccessToken({
      userId: user.id,
      deviceId: deviceRecord.id,
      sessionId: session.id,
      emailVerified,
    });

    return {
      accessToken,
      refreshToken: rawRefreshToken,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        emailVerified,
      },
      device: {
        id: deviceRecord.id,
        deviceLabel: deviceRecord.deviceLabel,
      },
      sessionId: session.id,
    };
  }

  
public async refreshSession(rawRefreshToken: string, meta: RequestMeta): Promise<AuthSessionResult> {
  const tokenHash = sha256Hex(rawRefreshToken);
  const now = new Date();

  const [existingSession] = await this.db
    .select()
    .from(sessions)
    .where(eq(sessions.refreshTokenHash, tokenHash))
    .limit(1);

  if (!existingSession) {
    throw new AppError({
      code: ErrorCodes.UNAUTHORIZED,
      statusCode: 401,
      message: 'Invalid refresh session.',
    });
  }

  // Reuse detection: revoke every still-active session in this token family.
  if (existingSession.revokedAt !== null || existingSession.replacedBySessionId !== null) {
    await this.db
      .update(sessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(sessions.tokenFamilyId, existingSession.tokenFamilyId),
          isNull(sessions.revokedAt)
        )
      );

    await this.auditService.record({
      actorUserId: existingSession.userId,
      actorDeviceId: existingSession.deviceId,
      action: 'auth.refresh_token_reuse_detected',
      targetType: 'session_family',
      targetId: existingSession.tokenFamilyId,
      ipAddress: meta.ipAddress,
      requestId: meta.requestId,
    });

    throw new AppError({
      code: ErrorCodes.REFRESH_TOKEN_REUSE_DETECTED,
      statusCode: 401,
      message: 'Session security violation detected. Please sign in again.',
    });
  }

  if (existingSession.expiresAt <= now) {
    throw new AppError({
      code: ErrorCodes.SESSION_REVOKED,
      statusCode: 401,
      message: 'Session has expired.',
    });
  }

  const [user] = await this.db
    .select()
    .from(users)
    .where(eq(users.id, existingSession.userId))
    .limit(1);

  const [device] = await this.db
    .select()
    .from(devices)
    .where(and(eq(devices.id, existingSession.deviceId), isNull(devices.revokedAt)))
    .limit(1);

  if (!user || user.status !== 'active' || !device) {
    throw new AppError({
      code: ErrorCodes.SESSION_REVOKED,
      statusCode: 401,
      message: 'Account or device is no longer active.',
    });
  }

  const newRawRefresh = generateOpaqueToken(48);
  const newHash = sha256Hex(newRawRefresh);
  const newExpiresAt = new Date(
    Date.now() + this.env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000
  );

  const newSession = await this.db.transaction(async (tx) => {
    // Atomically claim the old session. Only one concurrent request can win.
    const [claimed] = await tx
      .update(sessions)
      .set({
        revokedAt: now,
      })
      .where(
        and(
          eq(sessions.id, existingSession.id),
          isNull(sessions.revokedAt),
          isNull(sessions.replacedBySessionId)
        )
      )
      .returning({ id: sessions.id });

    // Another request already rotated this session.
    if (!claimed) {
      return null;
    }

    const [inserted] = await tx
      .insert(sessions)
      .values({
        userId: user.id,
        deviceId: device.id,
        tokenFamilyId: existingSession.tokenFamilyId,
        refreshTokenHash: newHash,
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
        expiresAt: newExpiresAt,
      })
      .returning();

    if (!inserted) {
      throw new AppError({
        code: ErrorCodes.INTERNAL_SERVER_ERROR,
        statusCode: 500,
        message: 'Failed to rotate session.',
      });
    }

    // Link the old session to its replacement.
    await tx
      .update(sessions)
      .set({
        replacedBySessionId: inserted.id,
      })
      .where(eq(sessions.id, existingSession.id));

    return inserted;
  });

  // A competing request won the atomic claim. Revoke the token family.
  if (!newSession) {
    await this.db
      .update(sessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(sessions.tokenFamilyId, existingSession.tokenFamilyId),
          isNull(sessions.revokedAt)
        )
      );

    await this.auditService.record({
      actorUserId: existingSession.userId,
      actorDeviceId: existingSession.deviceId,
      action: 'auth.refresh_token_reuse_detected',
      targetType: 'session_family',
      targetId: existingSession.tokenFamilyId,
      ipAddress: meta.ipAddress,
      requestId: meta.requestId,
    });

    throw new AppError({
      code: ErrorCodes.REFRESH_TOKEN_REUSE_DETECTED,
      statusCode: 401,
      message: 'Session security violation detected. Please sign in again.',
    });
  }

  const emailVerified = user.emailVerifiedAt !== null;
  const accessToken = await this.tokenService.signAccessToken({
    userId: user.id,
    deviceId: device.id,
    sessionId: newSession.id,
    emailVerified,
  });

    return {
      accessToken,
      refreshToken: newRawRefresh,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        emailVerified,
      },
      device: {
        id: device.id,
        deviceLabel: device.deviceLabel,
      },
      sessionId: newSession.id,
    };
  }

  public async logout(sessionId: string, userId: string, meta: RequestMeta): Promise<void> {
    await this.db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt)));

    await this.auditService.record({
      actorUserId: userId,
      action: 'auth.logout',
      targetType: 'session',
      targetId: sessionId,
      ipAddress: meta.ipAddress,
      requestId: meta.requestId,
    });
  }

  public async logoutAll(userId: string, meta: RequestMeta): Promise<void> {
    await this.db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));

    await this.auditService.record({
      actorUserId: userId,
      action: 'auth.logout_all',
      targetType: 'user',
      targetId: userId,
      ipAddress: meta.ipAddress,
      requestId: meta.requestId,
    });
  }

  public async requestPasswordReset(email: string, meta: RequestMeta): Promise<void> {
    const emailNormalized = normalizeEmail(email);
    const [user] = await this.db
      .select({ id: users.id, email: users.email, status: users.status })
      .from(users)
      .where(eq(users.emailNormalized, emailNormalized))
      .limit(1);

    // Always return success to caller to prevent account enumeration
    if (!user || user.status !== 'active') {
      return;
    }

    const rawToken = generateOpaqueToken(32);
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes

    await this.db.insert(verificationTokens).values({
      userId: user.id,
      purpose: 'password_reset',
      tokenHash,
      expiresAt,
    });

    await this.emailProvider.send({
      to: user.email,
      subject: 'Password reset request',
      actionUrl: `${this.env.APP_ORIGIN}/reset-password?token=${encodeURIComponent(rawToken)}`,
      template: 'password_reset',
    });

    await this.auditService.record({
      actorUserId: user.id,
      action: 'auth.password_reset_requested',
      targetType: 'user',
      targetId: user.id,
      ipAddress: meta.ipAddress,
      requestId: meta.requestId,
    });
  }

  
  public async completePasswordReset(
    rawToken: string,
    newPassword: string,
    meta: RequestMeta
  ): Promise<void> {
    const tokenHash = sha256Hex(rawToken);
    const now = new Date();

    const [record] = await this.db
      .select()
      .from(verificationTokens)
      .where(
        and(
          eq(verificationTokens.tokenHash, tokenHash),
          eq(verificationTokens.purpose, 'password_reset'),
          isNull(verificationTokens.consumedAt),
          gt(verificationTokens.expiresAt, now)
        )
      )
      .limit(1);

    if (!record) {
      throw new AppError({
        code: ErrorCodes.UNAUTHORIZED,
        statusCode: 400,
        message: 'Password reset token is invalid or expired.',
      });
    }

    const passwordHash = await argon2.hash(newPassword, ARGON2_OPTIONS);

    await this.db.transaction(async (tx) => {
      // Atomically consume the token before changing the password.
      const [consumed] = await tx
        .update(verificationTokens)
        .set({ consumedAt: now })
        .where(
          and(
            eq(verificationTokens.id, record.id),
            isNull(verificationTokens.consumedAt),
            gt(verificationTokens.expiresAt, now)
          )
        )
        .returning({ id: verificationTokens.id });

      if (!consumed) {
        throw new AppError({
          code: ErrorCodes.UNAUTHORIZED,
          statusCode: 400,
          message: 'Password reset token is invalid or expired.',
        });
      }

      await tx
        .update(users)
        .set({ passwordHash, updatedAt: now })
        .where(eq(users.id, record.userId));

      // Revoke all existing sessions on password reset.
      await tx
        .update(sessions)
        .set({ revokedAt: now })
        .where(and(eq(sessions.userId, record.userId), isNull(sessions.revokedAt)));
    });

    await this.auditService.record({
      actorUserId: record.userId,
      action: 'auth.password_reset_completed',
      targetType: 'user',
      targetId: record.userId,
      ipAddress: meta.ipAddress,
      requestId: meta.requestId,
    });
  }


  public async listSessions(userId: string) {
    return this.db
      .select({
        id: sessions.id,
        deviceId: sessions.deviceId,
        userAgent: sessions.userAgent,
        ipAddress: sessions.ipAddress,
        expiresAt: sessions.expiresAt,
        createdAt: sessions.createdAt,
      })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
      .orderBy(desc(sessions.createdAt))
      .limit(50);
  }
}
