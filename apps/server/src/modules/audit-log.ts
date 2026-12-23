import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { parse } from '../errors.ts';

const MAX_LIMIT = 200;
const isoTime = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());

/** Opaque cursor: base64url of `<created_at>|<id>` of the last entry of the previous page. */
const cursorSchema = z
  .string()
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/)
  .transform((value, ctx) => {
    const [created_at, id, ...rest] = Buffer.from(value, 'base64url').toString('utf8').split('|');
    if (!created_at || !id || rest.length || !/^[A-Z0-9]{26}$/.test(id)) {
      ctx.addIssue({ code: 'custom', message: 'invalid cursor' });
      return z.NEVER;
    }
    return { created_at, id };
  });

const querySchema = z.object({
  cursor: cursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(50),
  actor: z.string().min(1).max(200).optional(),
  action: z.string().min(1).max(100).optional(),
  from: isoTime.optional(),
  to: isoTime.optional(),
});

const auditLog: FastifyPluginAsync = async (app) => {
  // Who logged in and used which secret: only for the browser session. Details are redacted
  // like in the export (`/api/audit-log/export`, which stays the way to read everything).
  app.get('/api/audit-log', { config: { ownerOnly: true } }, async (request, reply) => {
    const { cursor, limit, ...filter } = parse(querySchema, request.query);
    const rows = app.ctx.repos.auditLog.search({ ...filter, after: cursor, limit: limit + 1 });
    const entries = rows.slice(0, limit);
    const last = entries.at(-1);
    reply.header('Cache-Control', 'no-store');
    return {
      entries: app.ctx.redactor.redactDeep(entries),
      next_cursor:
        rows.length > limit && last
          ? Buffer.from(`${last.created_at}|${last.id}`).toString('base64url')
          : null,
    };
  });
};

export default auditLog;
