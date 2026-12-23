import type { FastifyBaseLogger } from 'fastify';

/**
 * Log callback of the services. The optional error is logged as the `err` field, so the serializer
 * writes type, message and stack into the log only (never into a response).
 */
export type ErrLog = (message: string, err?: unknown) => void;

/** Adapts a pino logger to {@link ErrLog} at warn level. */
export function warnLog(logger: FastifyBaseLogger): ErrLog {
  return (message, err) =>
    err === undefined ? logger.warn(message) : logger.warn({ err }, message);
}
