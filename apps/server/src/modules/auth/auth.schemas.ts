import { z } from 'zod';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../../config/constants.js';

export const registerSchema = z
  .object({
    email: z.string().email().max(254),
    displayName: z.string().trim().min(2).max(80),
    password: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
    deviceLabel: z.string().trim().min(1).max(80).default('Web Browser'),
    identityPublicKey: z.string().min(32).max(512),
    signatureAlgorithm: z.enum(['ed25519', 'p256']).default('ed25519'),
  })
  .strict();

export const verifyEmailSchema = z
  .object({
    token: z.string().min(16).max(256),
  })
  .strict();

export const loginSchema = z
  .object({
    email: z.string().email().max(254),
    password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
    deviceId: z.string().uuid().optional(),
    deviceLabel: z.string().trim().min(1).max(80).default('Web Browser'),
    identityPublicKey: z.string().min(32).max(512).optional(),
    signatureAlgorithm: z.enum(['ed25519', 'p256']).default('ed25519'),
  })
  .strict();

export const requestPasswordResetSchema = z
  .object({
    email: z.string().email().max(254),
  })
  .strict();

export const completePasswordResetSchema = z
  .object({
    token: z.string().min(16).max(256),
    newPassword: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
  })
  .strict();

export const revokeSessionParamsSchema = z
  .object({
    sessionId: z.string().uuid(),
  })
  .strict();

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
