import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import type { ApiError } from '@werkbank/shared';

/**
 * Error with a stable code `<area>.<name>`. The web app shows the translation
 * `<area>:errors.<name>`; `message` is the German fallback for other clients.
 */
export class AppError extends Error {
  statusCode: number;
  code: string;
  details: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export const notFound = () => new AppError(404, 'common.not_found', 'Nicht gefunden.');

/** Validates request input; a failure becomes a 400 `common.validation`. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  return schema.parse(input ?? {});
}

export function errorBody(code: string, message: string, details?: unknown): ApiError {
  return { error: { code, message, ...(details === undefined ? {} : { details }) } };
}

export function errorHandler(error: unknown, request: FastifyRequest, reply: FastifyReply) {
  if (error instanceof AppError) {
    return reply.status(error.statusCode).send(errorBody(error.code, error.message, error.details));
  }
  if (error instanceof ZodError) {
    const details = error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    return reply.status(400).send(errorBody('common.validation', 'Ungültige Eingabe.', details));
  }
  const status = (error as FastifyError).statusCode ?? 500;
  if (status === 429) {
    return reply.status(429).send(errorBody('common.rate_limited', 'Zu viele Versuche.'));
  }
  if (status < 500) {
    return reply.status(status).send(errorBody('common.bad_request', 'Ungültige Anfrage.'));
  }
  request.log.error({ err: error }, 'request failed');
  return reply.status(500).send(errorBody('common.internal', 'Interner Fehler.'));
}
