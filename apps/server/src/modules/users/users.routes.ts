import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { API_PREFIX } from '../../config/constants.js';
import type { Database } from '../../infrastructure/database/client.js';
import { users } from '../../infrastructure/database/schema/index.js';
import { AppError } from '../../shared/errors/app-error.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';

const updateProfileSchema = z
  .object({
    displayName: z.string().trim().min(2).max(80),
  })
  .strict();

export async function registerUserRoutes(
  app: FastifyInstance,
  deps: { db: Database; authenticate: (req: FastifyRequest) => Promise<void> }
): Promise<void> {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    `${API_PREFIX}/users/me`,
    {
      preHandler: [deps.authenticate],
      schema: { tags: ['Users'], summary: 'Get authenticated user profile' },
    },
    async (request) => {
      const [user] = await deps.db
        .select({
          id: users.id,
          email: users.email,
          displayName: users.displayName,
          emailVerifiedAt: users.emailVerifiedAt,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.id, request.actor!.userId))
        .limit(1);

      if (!user) {
        throw new AppError({
          code: ErrorCodes.RESOURCE_NOT_FOUND,
          statusCode: 404,
          message: 'User not found.',
        });
      }

      return { user };
    }
  );

  typedApp.patch(
    `${API_PREFIX}/users/me`,
    {
      preHandler: [deps.authenticate],
      schema: { tags: ['Users'], summary: 'Update own profile', body: updateProfileSchema },
    },
    async (request) => {
      const [updated] = await deps.db
        .update(users)
        .set({ displayName: request.body.displayName, updatedAt: new Date() })
        .where(eq(users.id, request.actor!.userId))
        .returning({
          id: users.id,
          email: users.email,
          displayName: users.displayName,
          updatedAt: users.updatedAt,
        });

      return { user: updated };
    }
  );
}
