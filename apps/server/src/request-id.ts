import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/** An incoming id is only taken over if it cannot smuggle anything into log lines or headers. */
const ACCEPTED = /^[A-Za-z0-9._-]{8,64}$/;

/** Fastify `genReqId`: a valid `x-request-id` of the caller (proxy), else a fresh UUID. */
export function genReqId(req: IncomingMessage): string {
  const incoming = req.headers['x-request-id'];
  return typeof incoming === 'string' && ACCEPTED.test(incoming) ? incoming : randomUUID();
}
