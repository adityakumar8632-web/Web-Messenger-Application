import type { ErrorCode } from './error-codes.js';

export interface AppErrorOptions {
  code: ErrorCode;
  statusCode: number;
  message: string;
  expose?: boolean;
  cause?: unknown;
}

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly expose: boolean;

  constructor(options: AppErrorOptions) {
    super(options.message, { cause: options.cause });
    this.name = 'AppError';
    this.code = options.code;
    this.statusCode = options.statusCode;
    this.expose = options.expose ?? options.statusCode < 500;
  }
}
