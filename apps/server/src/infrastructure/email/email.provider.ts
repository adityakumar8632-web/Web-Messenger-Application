import type { FastifyBaseLogger } from 'fastify';
import type { AppEnv } from '../../config/env.js';

export interface EmailMessage {
  to: string;
  subject: string;
  actionUrl: string;
  template: 'email_verification' | 'password_reset' | 'organization_invite';
}

export interface EmailProvider {
  send(message: EmailMessage): Promise<void>;
}

/**
 * Safe development adapter: logs delivery metadata without leaking raw tokens in production.
 * Replace with an SMTP/SES/Postmark adapter before production launch.
 */
export function createEmailProvider(env: AppEnv, logger: FastifyBaseLogger): EmailProvider {
  if (env.EMAIL_PROVIDER === 'noop') {
    return {
      send: async () => undefined,
    };
  }

  return {
    send: async (message) => {
      if (env.NODE_ENV === 'development') {
        logger.info(
          { to: message.to, template: message.template, actionUrl: message.actionUrl },
          'Dev email dispatched'
        );
      } else {
        logger.info({ template: message.template }, 'Email queued for delivery');
      }
    },
  };
}
