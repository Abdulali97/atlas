/** Application error with an HTTP status. Never leaks internals to clients. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly expose: boolean;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    // Only 4xx errors are safe to expose verbatim; 5xx get a generic message.
    this.expose = status < 500;
  }
}

export const badRequest = (msg = 'Bad request', code = 'bad_request', details?: unknown) =>
  new AppError(400, code, msg, details);
export const unauthorized = (msg = 'Authentication required') =>
  new AppError(401, 'unauthorized', msg);
export const forbidden = (msg = 'Insufficient permissions') =>
  new AppError(403, 'forbidden', msg);
export const notFound = (msg = 'Not found') => new AppError(404, 'not_found', msg);
export const conflict = (msg: string, code = 'conflict', details?: unknown) =>
  new AppError(409, code, msg, details);
export const unprocessable = (msg: string, code = 'unprocessable', details?: unknown) =>
  new AppError(422, code, msg, details);
export const tooMany = (msg = 'Too many requests') =>
  new AppError(429, 'rate_limited', msg);
export const internal = (msg = 'Internal error') =>
  new AppError(500, 'internal_error', msg);