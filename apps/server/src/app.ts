import crypto from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import type { AppEnv } from './config/env.js';
import { REQUEST_ID_HEADER } from './config/constants.js';
import type { DatabaseClient } from './infrastructure/database/client.js';
import { createEmailProvider } from './infrastructure/email/email.provider.js';
import { buildLoggerOptions } from './infrastructure/observability/logger.js';
import { MetricsRegistry } from './infrastructure/observability/metrics.registry.js';
import { OutboxDispatcherWorker } from './infrastructure/realtime/outbox-dispatcher.worker.js';
import { createRealtimeHub, type RealtimeHub } from './infrastructure/realtime/socket-server.js';
import { createObjectStorageAdapter } from './infrastructure/storage/object-storage.adapter.js';
import { createAuthenticateHook } from './middleware/authenticate.middleware.js';
import { createCsrfGuard } from './middleware/csrf.middleware.js';
import { registerErrorHandler } from './plugins/error-handler.plugin.js';
import { registerHealthRoutes } from './plugins/health.routes.js';
import { registerRequestContextHooks } from './plugins/request-context.plugin.js';
import { registerSecurityPlugins } from './plugins/security-headers.plugin.js';
import { registerSwagger } from './plugins/swagger.plugin.js';
import { AuditService } from './modules/audit/audit.service.js';
import { AuthService } from './modules/auth/auth.service.js';
import { registerAuthRoutes } from './modules/auth/auth.routes.js';
import { TokenService } from './modules/auth/token.service.js';
import { AttachmentsService } from './modules/attachments/attachments.service.js';
import { registerAttachmentRoutes } from './modules/attachments/attachments.routes.js';
import { ConversationMembershipService } from './modules/conversations/conversation-membership.service.js';
import { registerConversationRoutes } from './modules/conversations/conversations.routes.js';
import { DevicesService } from './modules/devices/devices.service.js';
import { registerDeviceRoutes } from './modules/devices/devices.routes.js';
import { EncryptionService } from './modules/encryption/encryption.service.js';
import { registerEncryptionRoutes } from './modules/encryption/encryption.routes.js';
import { MessageDeliveryService } from './modules/messaging/message-delivery.service.js';
import { registerMessagingRoutes } from './modules/messaging/messaging.routes.js';
import { OrganizationsService } from './modules/organizations/organizations.service.js';
import { registerOrganizationRoutes } from './modules/organizations/organizations.routes.js';
import { registerUserRoutes } from './modules/users/users.routes.js';

export interface BuildAppOptions {
  env: AppEnv;
  database: DatabaseClient;
  enableRealtime?: boolean;
  enableOutboxWorker?: boolean;
}

export interface BuiltApp {
  app: FastifyInstance;
  realtimeHub: RealtimeHub | null;
  outboxWorker: OutboxDispatcherWorker | null;
  close: () => Promise<void>;
}

export async function buildApp(options: BuildAppOptions): Promise<BuiltApp> {
  const { env, database } = options;

  const app = Fastify({
    logger: buildLoggerOptions(env),
    bodyLimit: env.MAX_BODY_BYTES,
    requestIdHeader: REQUEST_ID_HEADER,
    genReqId: (req) => {
      const incoming = req.headers[REQUEST_ID_HEADER];
      if (typeof incoming === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(incoming)) {
        return incoming;
      }
      return crypto.randomUUID();
    },
    trustProxy: env.NODE_ENV === 'production',
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const metrics = new MetricsRegistry();
  registerRequestContextHooks(app, metrics);
  registerErrorHandler(app);

  await registerSecurityPlugins(app, env);
  await registerSwagger(app, env);

  // Shared infrastructure & domain services (explicit dependency injection)
  const emailProvider = createEmailProvider(env, app.log);
  const storageAdapter = createObjectStorageAdapter(env);
  const auditService = new AuditService(database.db);
  const tokenService = new TokenService(env);

  let realtimeHub: RealtimeHub | null = null;

  const authService = new AuthService(env, database.db, tokenService, emailProvider, auditService);
  const devicesService = new DevicesService(database.db, auditService, (deviceId) => {
    realtimeHub?.disconnectDevice(deviceId);
  });
  const organizationsService = new OrganizationsService(database.db, auditService);
  const conversationService = new ConversationMembershipService(
    database.db,
    organizationsService,
    auditService,
    (conversationId, userId) => {
      realtimeHub?.evictUserFromConversation(conversationId, userId);
    }
  );
  const encryptionService = new EncryptionService(
    env,
    database.db,
    conversationService,
    auditService
  );
  const messageService = new MessageDeliveryService(env, database.db, conversationService);
  const attachmentsService = new AttachmentsService(
    env,
    database.db,
    storageAdapter,
    conversationService,
    auditService
  );

  const authenticate = createAuthenticateHook(database.db, tokenService);
  const verifyCsrf = createCsrfGuard(env);

  await registerHealthRoutes(app, { env, database, metrics });
  await registerAuthRoutes(app, { env, authService, authenticate, verifyCsrf });
  await registerUserRoutes(app, { db: database.db, authenticate });
  await registerDeviceRoutes(app, { devicesService, authenticate });
  await registerOrganizationRoutes(app, { organizationsService, authenticate });
  await registerConversationRoutes(app, { conversationService, authenticate });
  await registerEncryptionRoutes(app, { encryptionService, authenticate });
  await registerMessagingRoutes(app, { messageService, authenticate });
  await registerAttachmentRoutes(app, { attachmentsService, authenticate });

  let outboxWorker: OutboxDispatcherWorker | null = null;
  if (options.enableRealtime ?? true) {
    realtimeHub = createRealtimeHub({
      httpServer: app.server,
      env,
      db: database.db,
      logger: app.log,
      tokenService,
      conversationService,
      messageService,
      encryptionService,
      metrics,
    });

    if (options.enableOutboxWorker ?? true) {
      outboxWorker = new OutboxDispatcherWorker(
        env,
        database.db,
        realtimeHub,
        metrics,
        app.log
      );
      outboxWorker.start();
    }
  }

  return {
    app,
    realtimeHub,
    outboxWorker,
    close: async () => {
      outboxWorker?.stop();
      if (realtimeHub) {
        await realtimeHub.close();
      }
      await app.close();
    },
  };
}
