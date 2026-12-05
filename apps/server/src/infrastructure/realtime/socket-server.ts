import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyBaseLogger } from 'fastify';
import type { AppEnv } from '../../config/env.js';
import { MAX_SOCKETS_PER_DEVICE } from '../../config/constants.js';
import type { Database } from '../database/client.js';
import { devices, sessions, users } from '../database/schema/index.js';
import type { TokenService } from '../../modules/auth/token.service.js';
import type { ConversationMembershipService } from '../../modules/conversations/conversation-membership.service.js';
import type { MessageDeliveryService } from '../../modules/messaging/message-delivery.service.js';
import type { EncryptionService } from '../../modules/encryption/encryption.service.js';
import type { MetricsRegistry } from '../observability/metrics.registry.js';
import type { AuthenticatedActor } from '../../shared/types/auth-context.js';
import { AppError } from '../../shared/errors/app-error.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';

interface SocketData {
  actor: AuthenticatedActor;
}

const joinLeaveSchema = z.object({ conversationId: z.string().uuid() }).strict();

const socketSendMessageSchema = z
  .object({
    conversationId: z.string().uuid(),
    clientMessageId: z.string().uuid(),
    mlsEpoch: z.number().int().nonnegative(),
    contentType: z.enum(['application', 'reaction', 'edit', 'tombstone']).default('application'),
    ciphertextBlob: z.string().min(24),
    replyToMessageId: z.string().uuid().optional(),
    attachmentIds: z.array(z.string().uuid()).max(10).optional(),
    clientTimestamp: z.string().datetime().optional(),
  })
  .strict();

const socketSyncSchema = z
  .object({
    conversationId: z.string().uuid(),
    afterSequence: z.number().int().nonnegative(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();

const socketReceiptSchema = z
  .object({
    conversationId: z.string().uuid(),
    messageId: z.string().uuid(),
    status: z.enum(['delivered', 'read']),
  })
  .strict();

const socketTypingSchema = z
  .object({
    conversationId: z.string().uuid(),
    isTyping: z.boolean(),
  })
  .strict();

export interface RealtimeHub {
  io: SocketIOServer;
  evictUserFromConversation: (conversationId: string, userId: string) => void;
  disconnectDevice: (deviceId: string) => void;
  publishOutboxEvent: (eventType: string, aggregateId: string, payload: Record<string, unknown>) => void;
  close: () => Promise<void>;
}

export function createRealtimeHub(deps: {
  httpServer: HttpServer;
  env: AppEnv;
  db: Database;
  logger: FastifyBaseLogger;
  tokenService: TokenService;
  conversationService: ConversationMembershipService;
  messageService: MessageDeliveryService;
  encryptionService: EncryptionService;
  metrics: MetricsRegistry;
}): RealtimeHub {
  const allowedOrigins = new Set(deps.env.CORS_ALLOWED_ORIGINS);

  const io = new SocketIOServer(deps.httpServer, {
    cors: {
      origin: (origin, cb) => {
        if (!origin || allowedOrigins.has(origin)) {
          cb(null, true);
          return;
        }
        cb(new Error('Origin not allowed'));
      },
      credentials: true,
    },
    maxHttpBufferSize: deps.env.MAX_CIPHERTEXT_BYTES + 16_384,
    pingInterval: 25_000,
    pingTimeout: 20_000,
    transports: ['websocket', 'polling'],
  });

  const deviceSockets = new Map<string, Set<string>>();

  // Handshake authentication & session/device verification
  io.use(async (socket, next) => {
    try {
      const authToken =
        typeof socket.handshake.auth['token'] === 'string'
          ? socket.handshake.auth['token']
          : typeof socket.handshake.headers.authorization === 'string' &&
              socket.handshake.headers.authorization.startsWith('Bearer ')
            ? socket.handshake.headers.authorization.slice('Bearer '.length).trim()
            : '';

      if (!authToken) {
        return next(new Error(ErrorCodes.UNAUTHORIZED));
      }

      const actor = await deps.tokenService.verifyAccessToken(authToken);

      const [active] = await deps.db
        .select({
          sessionId: sessions.id,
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
            isNull(sessions.revokedAt)
          )
        )
        .limit(1);

      if (!active || active.userStatus !== 'active' || active.deviceRevokedAt !== null) {
        return next(new Error(ErrorCodes.SESSION_REVOKED));
      }

      const existingForDevice = deviceSockets.get(actor.deviceId);
      if (existingForDevice && existingForDevice.size >= MAX_SOCKETS_PER_DEVICE) {
        return next(new Error(ErrorCodes.RATE_LIMIT_EXCEEDED));
      }

      (socket.data as SocketData).actor = {
        ...actor,
        emailVerified: active.emailVerifiedAt !== null,
      };
      next();
    } catch {
      next(new Error(ErrorCodes.UNAUTHORIZED));
    }
  });

  io.on('connection', (socket: Socket) => {
    const actor = (socket.data as SocketData).actor;
    const set = deviceSockets.get(actor.deviceId) ?? new Set<string>();
    set.add(socket.id);
    deviceSockets.set(actor.deviceId, set);
    deps.metrics.setActiveSockets(io.engine.clientsCount);

    void socket.join(`user:${actor.userId}`);
    void socket.join(`device:${actor.deviceId}`);

    const replyError = (ack: unknown, err: unknown): void => {
      const appErr =
        err instanceof AppError
          ? err
          : new AppError({
              code: ErrorCodes.VALIDATION_ERROR,
              statusCode: 400,
              message: 'Invalid event payload or operation.',
            });
      const payload = { ok: false, error: { code: appErr.code, message: appErr.message } };
      if (typeof ack === 'function') {
        (ack as (res: unknown) => void)(payload);
      } else {
        socket.emit('server:error', payload.error);
      }
    };

    socket.on('conversation:join', async (raw: unknown, ack?: unknown) => {
      try {
        const parsed = joinLeaveSchema.parse(raw);
        await deps.conversationService.requireActiveMember(parsed.conversationId, actor.userId);
        await socket.join(`conversation:${parsed.conversationId}`);
        if (typeof ack === 'function') {
          (ack as (res: unknown) => void)({ ok: true, conversationId: parsed.conversationId });
        }
      } catch (err) {
        replyError(ack, err);
      }
    });

    socket.on('conversation:leave', async (raw: unknown, ack?: unknown) => {
      try {
        const parsed = joinLeaveSchema.parse(raw);
        await socket.leave(`conversation:${parsed.conversationId}`);
        if (typeof ack === 'function') {
          (ack as (res: unknown) => void)({ ok: true });
        }
      } catch (err) {
        replyError(ack, err);
      }
    });

    socket.on('message:send', async (raw: unknown, ack?: unknown) => {
      try {
        const parsed = socketSendMessageSchema.parse(raw);
        const result = await deps.messageService.sendMessage({
          ...parsed,
          senderUserId: actor.userId,
          senderDeviceId: actor.deviceId,
        });
        if (typeof ack === 'function') {
          (ack as (res: unknown) => void)({
            ok: true,
            messageId: result.message.id,
            sequence: result.message.sequence,
            createdAt: result.message.createdAt.toISOString(),
            deduplicated: result.deduplicated,
          });
        }
      } catch (err) {
        replyError(ack, err);
      }
    });

    socket.on('message:sync', async (raw: unknown, ack?: unknown) => {
      try {
        const parsed = socketSyncSchema.parse(raw);
        const result = await deps.messageService.syncAfterSequence({
          conversationId: parsed.conversationId,
          userId: actor.userId,
          afterSequence: parsed.afterSequence,
          limit: parsed.limit,
        });
        if (typeof ack === 'function') {
          (ack as (res: unknown) => void)({ ok: true, ...result });
        }
      } catch (err) {
        replyError(ack, err);
      }
    });

    socket.on('message:receipt', async (raw: unknown, ack?: unknown) => {
      try {
        const parsed = socketReceiptSchema.parse(raw);
        await deps.messageService.recordReceipt({
          conversationId: parsed.conversationId,
          messageId: parsed.messageId,
          userId: actor.userId,
          status: parsed.status,
        });
        if (typeof ack === 'function') {
          (ack as (res: unknown) => void)({ ok: true });
        }
      } catch (err) {
        replyError(ack, err);
      }
    });

    // Ephemeral typing indicator (never persisted)
    socket.on('typing:update', async (raw: unknown) => {
      try {
        const parsed = socketTypingSchema.parse(raw);
        const room = `conversation:${parsed.conversationId}`;
        if (!socket.rooms.has(room)) {
          return;
        }
        socket.to(room).emit('typing:updated', {
          conversationId: parsed.conversationId,
          userId: actor.userId,
          isTyping: parsed.isTyping,
        });
      } catch {
        // Drop malformed ephemeral typing events silently
      }
    });

    socket.on('disconnect', () => {
      const current = deviceSockets.get(actor.deviceId);
      if (current) {
        current.delete(socket.id);
        if (current.size === 0) {
          deviceSockets.delete(actor.deviceId);
        }
      }
      deps.metrics.setActiveSockets(io.engine.clientsCount);
    });
  });

  const evictUserFromConversation = (conversationId: string, userId: string): void => {
    const userRoom = io.sockets.adapter.rooms.get(`user:${userId}`);
    if (!userRoom) {
      return;
    }
    const convRoom = `conversation:${conversationId}`;
    for (const socketId of userRoom) {
      const sock = io.sockets.sockets.get(socketId);
      if (sock) {
        void sock.leave(convRoom);
      }
    }
  };

  const disconnectDevice = (deviceId: string): void => {
    const devRoom = io.sockets.adapter.rooms.get(`device:${deviceId}`);
    if (!devRoom) {
      return;
    }
    for (const socketId of devRoom) {
      const sock = io.sockets.sockets.get(socketId);
      sock?.disconnect(true);
    }
  };

  const publishOutboxEvent = (
    eventType: string,
    aggregateId: string,
    payload: Record<string, unknown>
  ): void => {
    if (eventType === 'encryption:protocol-message' && typeof payload['targetDeviceId'] === 'string') {
      io.to(`device:${payload['targetDeviceId']}`).emit(eventType, payload);
      return;
    }
    io.to(`conversation:${aggregateId}`).emit(eventType, payload);
  };

  return {
    io,
    evictUserFromConversation,
    disconnectDevice,
    publishOutboxEvent,
    close: async () => {
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });
    },
  };
}
