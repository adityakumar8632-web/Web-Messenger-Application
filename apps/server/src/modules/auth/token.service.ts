import { SignJWT, jwtVerify } from 'jose';
import type { AppEnv } from '../../config/env.js';
import type { AuthenticatedActor } from '../../shared/types/auth-context.js';
import { AppError } from '../../shared/errors/app-error.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';

const ACCESS_TOKEN_ALG = 'HS256';

export class TokenService {
  private readonly secretKey: Uint8Array;

  constructor(private readonly env: AppEnv) {
    this.secretKey = new TextEncoder().encode(env.JWT_ACCESS_SECRET);
  }

  public async signAccessToken(actor: AuthenticatedActor): Promise<string> {
    return new SignJWT({
      did: actor.deviceId,
      sid: actor.sessionId,
      ev: actor.emailVerified,
    })
      .setProtectedHeader({ alg: ACCESS_TOKEN_ALG, typ: 'JWT' })
      .setSubject(actor.userId)
      .setIssuer(this.env.JWT_ISSUER)
      .setAudience(this.env.JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${this.env.ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(this.secretKey);
  }

  public async verifyAccessToken(token: string): Promise<AuthenticatedActor> {
    try {
      const { payload } = await jwtVerify(token, this.secretKey, {
        algorithms: [ACCESS_TOKEN_ALG],
        issuer: this.env.JWT_ISSUER,
        audience: this.env.JWT_AUDIENCE,
      });

      const userId = payload.sub;
      const deviceId = payload['did'];
      const sessionId = payload['sid'];
      const emailVerified = payload['ev'];

      if (
        typeof userId !== 'string' ||
        typeof deviceId !== 'string' ||
        typeof sessionId !== 'string' ||
        typeof emailVerified !== 'boolean'
      ) {
        throw new Error('Missing required JWT claims');
      }

      return { userId, deviceId, sessionId, emailVerified };
    } catch {
      throw new AppError({
        code: ErrorCodes.UNAUTHORIZED,
        statusCode: 401,
        message: 'Invalid or expired access token.',
      });
    }
  }
}
