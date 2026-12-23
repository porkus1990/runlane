import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import type { ApiError } from '@runlane/shared';

/**
 * Error with a stable code `<area>.<name>`. The web app shows the translation
 * `<area>:errors.<name>`; `message` is the German fallback for other clients.
 */
export class AppError extends Error {
  statusCode: number;
  code: string;
  details: unknown;
  /** Extra response headers, e.g. `retry-after`. */
  headers: Record<string, string> | undefined;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: unknown,
    headers?: Record<string, string>,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.headers = headers;
  }
}

export const notFound = () => new AppError(404, 'common.not_found', 'Nicht gefunden.');

/** Validates request input; a failure becomes a 400 `common.validation`. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  return schema.parse(input ?? {});
}

/**
 * `request_id` (the `x-request-id` of the response) sits next to `error` so that existing fields
 * keep their place; users can quote it to the operator, who finds the log line with it.
 */
export function errorBody(
  code: string,
  message: string,
  details?: unknown,
  requestId?: string,
): ApiError & { request_id?: string } {
  return {
    error: { code, message, ...(details === undefined ? {} : { details }) },
    ...(requestId === undefined ? {} : { request_id: requestId }),
  };
}

export function errorHandler(error: unknown, request: FastifyRequest, reply: FastifyReply) {
  if (error instanceof AppError) {
    if (error.headers) reply.headers(error.headers);
    return reply
      .status(error.statusCode)
      .send(errorBody(error.code, error.message, error.details, request.id));
  }
  if (error instanceof ZodError) {
    const details = error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    return reply
      .status(400)
      .send(errorBody('common.validation', 'Ungültige Eingabe.', details, request.id));
  }
  const status = (error as FastifyError).statusCode ?? 500;
  if (status === 429) {
    return reply
      .status(429)
      .send(errorBody('common.rate_limited', 'Zu viele Versuche.', undefined, request.id));
  }
  if (status < 500) {
    return reply
      .status(status)
      .send(errorBody('common.bad_request', 'Ungültige Anfrage.', undefined, request.id));
  }
  request.log.error({ err: error }, 'request failed');
  return reply
    .status(500)
    .send(errorBody('common.internal', 'Interner Fehler.', undefined, request.id));
}
