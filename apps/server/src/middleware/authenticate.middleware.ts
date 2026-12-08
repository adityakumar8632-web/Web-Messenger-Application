import type { FastifyRequest } from 'fastify';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Database } from '../infrastructure/database/client.js';
import { devices, sessions, users } from '../infrastructure/database/schema/index.js';
import type { TokenService } from '../modules/auth/token.service.js';
import type { AuthenticatedActor } from '../shared/types/auth-context.js';
import { AppError } from '../shared/errors/app-error.js';
import { ErrorCodes } from '../shared/errors/error-codes.js';

declare module 'fastify' {
  interface FastifyRequest {
    actor?: AuthenticatedActor;
  }
}

export function createAuthenticateHook(db: Database, tokenService: TokenService) {
  return async function authenticateRequest(request: FastifyRequest): Promise<void> {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AppError({
        code: ErrorCodes.UNAUTHORIZED,
        statusCode: 401,
        message: 'Authentication required.',
      });
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const actor = await tokenService.verifyAccessToken(token);

    // Verify session, expiry, device, and user are still active.
    const [activeSession] = await db
      .select({
        sessionId: sessions.id,
        sessionRevokedAt: sessions.revokedAt,
        deviceRevokedAt: devices.revokedAt,
        userStatus: users.status,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(sessions)
      .innerJoin(devices, eq(sessions.deviceId, devices.id))
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(
        and(
          eq(sessions.id, actor.sessionId),
          eq(sessions.userId, actor.userId),
          eq(sessions.deviceId, actor.deviceId),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date())
        )
      )
      .limit(1);

    if (!activeSession || activeSession.userStatus !== 'active') {
      throw new AppError({
        code: ErrorCodes.SESSION_REVOKED,
        statusCode: 401,
        message: 'Session is no longer active.',
      });
    }

    if (activeSession.deviceRevokedAt !== null) {
      throw new AppError({
        code: ErrorCodes.DEVICE_REVOKED,
        statusCode: 401,
        message: 'This device has been revoked.',
      });
    }

    request.actor = {
      ...actor,
      emailVerified: activeSession.emailVerifiedAt !== null,
    };
  };
}

export function requireVerifiedEmail(request: FastifyRequest): AuthenticatedActor {
  const actor = request.actor;
  if (!actor) {
    throw new AppError({
      code: ErrorCodes.UNAUTHORIZED,
      statusCode: 401,
      message: 'Authentication required.',
    });
  }
  if (!actor.emailVerified) {
    throw new AppError({
      code: ErrorCodes.EMAIL_NOT_VERIFIED,
      statusCode: 403,
      message: 'Email verification is required for this action.',
    });
  }
  return actor;
}
