import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { AppEnv } from '../../config/env.js';
import { API_PREFIX, REFRESH_COOKIE_NAME } from '../../config/constants.js';
import type { AuthService, RequestMeta } from './auth.service.js';
import {
  completePasswordResetSchema,
  loginSchema,
  registerSchema,
  requestPasswordResetSchema,
  revokeSessionParamsSchema,
  verifyEmailSchema,
} from './auth.schemas.js';
import { AppError } from '../../shared/errors/app-error.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';

function buildRequestMeta(request: FastifyRequest): RequestMeta {
  return {
    ipAddress: request.ip ?? null,
    userAgent: typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : null,
    requestId: request.id,
  };
}

function setRefreshCookie(reply: FastifyReply, env: AppEnv, refreshToken: string): void {
  reply.setCookie(REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: `${API_PREFIX}/auth`,
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60,
    domain: env.COOKIE_DOMAIN || undefined,
  });
}

function clearRefreshCookie(reply: FastifyReply, env: AppEnv): void {
  reply.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: `${API_PREFIX}/auth`,
    domain: env.COOKIE_DOMAIN || undefined,
  });
}

export interface AuthRoutesDeps {
  env: AppEnv;
  authService: AuthService;
  authenticate: (request: FastifyRequest) => Promise<void>;
  verifyCsrf: (request: FastifyRequest) => Promise<void>;
}

export async function registerAuthRoutes(app: FastifyInstance, deps: AuthRoutesDeps): Promise<void> {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const authRateLimit = {
    rateLimit: {
      max: deps.env.AUTH_RATE_LIMIT_MAX,
      timeWindow: deps.env.AUTH_RATE_LIMIT_WINDOW_MS,
    },
  };

  typedApp.post(
    `${API_PREFIX}/auth/register`,
    {
      config: authRateLimit,
      schema: { tags: ['Auth'], summary: 'Register a new user account and initial device', body: registerSchema },
    },
    async (request, reply) => {
      const result = await deps.authService.register(request.body, buildRequestMeta(request));
      setRefreshCookie(reply, deps.env, result.refreshToken);
      return reply.status(201).send({
        accessToken: result.accessToken,
        user: result.user,
        device: result.device,
        sessionId: result.sessionId,
      });
    }
  );

  typedApp.post(
    `${API_PREFIX}/auth/verify-email`,
    {
      config: authRateLimit,
      schema: { tags: ['Auth'], summary: 'Verify account email address', body: verifyEmailSchema },
    },
    async (request, reply) => {
      await deps.authService.verifyEmail(request.body.token, buildRequestMeta(request));
      return reply.status(200).send({ verified: true });
    }
  );

  typedApp.post(
    `${API_PREFIX}/auth/login`,
    {
      config: authRateLimit,
      schema: { tags: ['Auth'], summary: 'Authenticate user and issue session', body: loginSchema },
    },
    async (request, reply) => {
      const result = await deps.authService.login(request.body, buildRequestMeta(request));
      setRefreshCookie(reply, deps.env, result.refreshToken);
      return reply.status(200).send({
        accessToken: result.accessToken,
        user: result.user,
        device: result.device,
        sessionId: result.sessionId,
      });
    }
  );

  typedApp.post(
    `${API_PREFIX}/auth/refresh`,
    {
      config: authRateLimit,
      preHandler: [deps.verifyCsrf],
      schema: { tags: ['Auth'], summary: 'Rotate refresh cookie and issue new access token' },
    },
    async (request, reply) => {
      const cookieToken = request.cookies[REFRESH_COOKIE_NAME];
      if (!cookieToken) {
        throw new AppError({
          code: ErrorCodes.UNAUTHORIZED,
          statusCode: 401,
          message: 'Refresh cookie missing.',
        });
      }

      try {
        const result = await deps.authService.refreshSession(cookieToken, buildRequestMeta(request));
        setRefreshCookie(reply, deps.env, result.refreshToken);
        return reply.status(200).send({
          accessToken: result.accessToken,
          user: result.user,
          device: result.device,
          sessionId: result.sessionId,
        });
      } catch (err) {
        clearRefreshCookie(reply, deps.env);
        throw err;
      }
    }
  );

  typedApp.post(
    `${API_PREFIX}/auth/logout`,
    {
      preHandler: [deps.authenticate, deps.verifyCsrf],
      schema: { tags: ['Auth'], summary: 'Revoke current session' },
    },
    async (request, reply) => {
      const actor = request.actor!;
      await deps.authService.logout(actor.sessionId, actor.userId, buildRequestMeta(request));
      clearRefreshCookie(reply, deps.env);
      return reply.status(200).send({ loggedOut: true });
    }
  );

  typedApp.post(
    `${API_PREFIX}/auth/logout-all`,
    {
      preHandler: [deps.authenticate, deps.verifyCsrf],
      schema: { tags: ['Auth'], summary: 'Revoke all sessions for current user' },
    },
    async (request, reply) => {
      const actor = request.actor!;
      await deps.authService.logoutAll(actor.userId, buildRequestMeta(request));
      clearRefreshCookie(reply, deps.env);
      return reply.status(200).send({ loggedOutAll: true });
    }
  );

  typedApp.post(
    `${API_PREFIX}/auth/password-reset/request`,
    {
      config: authRateLimit,
      schema: {
        tags: ['Auth'],
        summary: 'Request password reset email',
        body: requestPasswordResetSchema,
      },
    },
    async (request, reply) => {
      await deps.authService.requestPasswordReset(request.body.email, buildRequestMeta(request));
      return reply.status(202).send({ accepted: true });
    }
  );

  typedApp.post(
    `${API_PREFIX}/auth/password-reset/complete`,
    {
      config: authRateLimit,
      schema: {
        tags: ['Auth'],
        summary: 'Complete password reset using single-use token',
        body: completePasswordResetSchema,
      },
    },
    async (request, reply) => {
      await deps.authService.completePasswordReset(
        request.body.token,
        request.body.newPassword,
        buildRequestMeta(request)
      );
      clearRefreshCookie(reply, deps.env);
      return reply.status(200).send({ reset: true });
    }
  );

  typedApp.get(
    `${API_PREFIX}/auth/sessions`,
    {
      preHandler: [deps.authenticate],
      schema: { tags: ['Auth'], summary: 'List active sessions for current user' },
    },
    async (request) => {
      const items = await deps.authService.listSessions(request.actor!.userId);
      return { sessions: items };
    }
  );

  typedApp.delete(
    `${API_PREFIX}/auth/sessions/:sessionId`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Auth'],
        summary: 'Revoke a specific session',
        params: revokeSessionParamsSchema,
      },
    },
    async (request) => {
      await deps.authService.logout(
        request.params.sessionId,
        request.actor!.userId,
        buildRequestMeta(request)
      );
      return { revoked: true };
    }
  );
}
