
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DEPLOYMENT_STAGE: z.enum(['staging', 'production']).default('production'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  DATABASE_URL: z
    .string()
    .url()
    .refine(
      (v) => v.startsWith('postgres://') || v.startsWith('postgresql://'),
      'DATABASE_URL must be a valid PostgreSQL connection URI'
    ),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30_000),
  DB_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(500).default(5_000),

  APP_ORIGIN: z.string().url(),
  CORS_ALLOWED_ORIGINS: z
    .string()
    .min(1)
    .transform((raw) =>
      raw
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean)
    )
    .refine((origins) => origins.length > 0, 'At least one CORS origin is required')
    .refine(
      (origins) => !origins.includes('*'),
      'Wildcard (*) CORS origin is prohibited; specify explicit origins'
    ),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ISSUER: z.string().min(1).default('secure-business-group-chat'),
  JWT_AUDIENCE: z.string().min(1).default('group-chat-web'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  COOKIE_SECRET: z.string().min(32, 'COOKIE_SECRET must be at least 32 characters'),
  COOKIE_DOMAIN: z.string().optional().default(''),

  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(100),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(15),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  MAX_BODY_BYTES: z.coerce.number().int().min(1024).max(10_485_760).default(1_048_576),
  MAX_CIPHERTEXT_BYTES: z.coerce.number().int().min(1024).max(1_048_576).default(131_072),
  MAX_ATTACHMENT_BYTES: z.coerce.number().int().min(1024).max(104_857_600).default(26_214_400),

  EMAIL_PROVIDER: z.enum(['console', 'noop']).default('console'),
  EMAIL_FROM: z.string().email().default('no-reply@example.com'),

  STORAGE_PROVIDER: z.enum(['s3', 'memory']).default('s3'),
  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_BUCKET: z.string().min(1).default('groupchat-encrypted-attachments'),
  S3_ACCESS_KEY_ID: z.string().min(1).default('minioadmin'),
  S3_SECRET_ACCESS_KEY: z.string().min(1).default('replace_with_local_minio_password'),
  S3_FORCE_PATH_STYLE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  SIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(30).max(900).default(300),

  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(10_000).default(500),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(200).default(50),
  OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),

  METRICS_AUTH_TOKEN: z.string().min(16, 'METRICS_AUTH_TOKEN must be at least 16 characters'),
});

export type AppEnv = z.infer<typeof envSchema>;

function isPlaceholderSecret(value: string): boolean {
  return /^(replace_with_|change_me$|changeme$|your[_-])/i.test(value.trim());
}

export function parseEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  if (parsed.data.NODE_ENV === 'production') {
    const productionSecrets = [
      ['JWT_ACCESS_SECRET', parsed.data.JWT_ACCESS_SECRET],
      ['COOKIE_SECRET', parsed.data.COOKIE_SECRET],
      ['METRICS_AUTH_TOKEN', parsed.data.METRICS_AUTH_TOKEN],
    ] as const;

    for (const [name, value] of productionSecrets) {
      if (isPlaceholderSecret(value)) {
        throw new Error(`${name} must not use a placeholder value in production`);
      }
    }

    if (parsed.data.METRICS_AUTH_TOKEN.length < 32) {
      throw new Error('METRICS_AUTH_TOKEN must be at least 32 characters in production');
    }

    if (parsed.data.DEPLOYMENT_STAGE === 'production') {
      if (parsed.data.STORAGE_PROVIDER === 'memory') {
        throw new Error('STORAGE_PROVIDER=memory is not allowed in production');
      }

      if (!parsed.data.S3_ENDPOINT) {
        throw new Error('S3_ENDPOINT is required when STORAGE_PROVIDER=s3 in production');
      }

      if (
        parsed.data.S3_ACCESS_KEY_ID === 'minioadmin' ||
        isPlaceholderSecret(parsed.data.S3_ACCESS_KEY_ID) ||
        isPlaceholderSecret(parsed.data.S3_SECRET_ACCESS_KEY)
      ) {
        throw new Error(
          'S3 credentials must not use default or placeholder values in production'
        );
      }

      if (parsed.data.EMAIL_PROVIDER === 'console' || parsed.data.EMAIL_PROVIDER === 'noop') {
        throw new Error(
          'EMAIL_PROVIDER must use a real delivery provider in production; console and noop are development-only'
        );
      }
    }
  }

  return parsed.data;
}
