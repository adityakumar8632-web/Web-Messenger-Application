import { describe, expect, it } from 'vitest';
import { AppError } from '../../shared/errors/app-error.js';
import { ErrorCodes } from '../../shared/errors/error-codes.js';

describe('AppError', () => {
  it('exposes 4xx error messages by default', () => {
    const err = new AppError({
      code: ErrorCodes.CONVERSATION_MEMBER_LIMIT_REACHED,
      statusCode: 409,
      message: 'This conversation has reached its member limit.',
    });
    expect(err.expose).toBe(true);
    expect(err.code).toBe('CONVERSATION_MEMBER_LIMIT_REACHED');
  });

  it('hides 5xx error messages by default', () => {
    const err = new AppError({
      code: ErrorCodes.INTERNAL_SERVER_ERROR,
      statusCode: 500,
      message: 'Internal DB credentials',
    });
    expect(err.expose).toBe(false);
  });
});
