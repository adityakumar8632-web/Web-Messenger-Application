import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { API_PREFIX } from '../../config/constants.js';
import type { DevicesService } from './devices.service.js';

const registerDeviceSchema = z
  .object({
    deviceLabel: z.string().trim().min(1).max(80),
    identityPublicKey: z.string().min(32).max(512),
    signatureAlgorithm: z.enum(['ed25519', 'p256']).default('ed25519'),
  })
  .strict();

const deviceParamsSchema = z.object({ deviceId: z.string().uuid() }).strict();

export async function registerDeviceRoutes(
  app: FastifyInstance,
  deps: { devicesService: DevicesService; authenticate: (req: FastifyRequest) => Promise<void> }
): Promise<void> {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    `${API_PREFIX}/devices`,
    {
      preHandler: [deps.authenticate],
      schema: { tags: ['Devices'], summary: 'List devices registered to the current user' },
    },
    async (request) => {
      const items = await deps.devicesService.listUserDevices(request.actor!.userId);
      return { devices: items };
    }
  );

  typedApp.post(
    `${API_PREFIX}/devices`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Devices'],
        summary: 'Register a new device cryptographic identity',
        body: registerDeviceSchema,
      },
    },
    async (request, reply) => {
      const device = await deps.devicesService.registerDevice({
        userId: request.actor!.userId,
        deviceLabel: request.body.deviceLabel,
        identityPublicKey: request.body.identityPublicKey,
        signatureAlgorithm: request.body.signatureAlgorithm,
        requestId: request.id,
      });
      return reply.status(201).send({ device });
    }
  );

  typedApp.delete(
    `${API_PREFIX}/devices/:deviceId`,
    {
      preHandler: [deps.authenticate],
      schema: {
        tags: ['Devices'],
        summary: 'Revoke a device, its sessions, and unused MLS key packages',
        params: deviceParamsSchema,
      },
    },
    async (request) => {
      await deps.devicesService.revokeDevice({
        userId: request.actor!.userId,
        actorDeviceId: request.actor!.deviceId,
        targetDeviceId: request.params.deviceId,
        requestId: request.id,
      });
      return { revoked: true };
    }
  );
}
