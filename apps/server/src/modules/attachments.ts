/** Files of cards: upload, list, read and delete; and the download for the runner of a run. */
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ATTACHMENT_LIMITS, isImageType } from '@runlane/shared/attachments';
import {
  addAttachment,
  attachmentData,
  deleteAttachment,
  getAttachment,
  listAttachments,
  readRunAttachment,
  tooLarge,
} from '../attachments/service.ts';
import { actorOf } from '../auth/guard.ts';
import { findCard } from '../board/common.ts';
import { AppError, errorHandler, parse } from '../errors.ts';

type Id = { Params: { id: string } };

const nameQuery = z.strictObject({ name: z.string().min(1).max(1000) });
const epochQuery = z.strictObject({ epoch: z.coerce.number().int().min(0).optional() });

/** RFC 6266: a plain fallback and the exact name, percent encoded. */
function disposition(type: 'inline' | 'attachment', name: string): string {
  const plain = name.replace(/[^A-Za-z0-9._ -]/g, '_');
  const exact = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${plain}"; filename*=UTF-8''${exact}`;
}

/** Uploaded content is foreign: nothing of it may run or load anything in our origin. */
function sendFile(reply: FastifyReply, name: string, mime: string, data: Buffer) {
  const inline = isImageType(mime);
  const text = mime.startsWith('text/') || mime === 'application/json';
  return reply
    .header('Content-Type', text ? `${mime}; charset=utf-8` : mime)
    .header('Content-Disposition', disposition(inline ? 'inline' : 'attachment', name))
    .header('Content-Security-Policy', "default-src 'none'; sandbox; frame-ancestors 'none'")
    .header('X-Content-Type-Options', 'nosniff')
    .header('Cache-Control', 'private, max-age=600')
    .send(data);
}

const attachments: FastifyPluginAsync = async (app) => {
  const { ctx } = app;

  // Its own scope: the body is the raw file here and nowhere else. Only one content type, which
  // no HTML form can send.
  await app.register(async (upload) => {
    upload.removeAllContentTypeParsers();
    upload.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer' },
      (_request, body, done) => done(null, body),
    );
    upload.post<Id>(
      '/api/cards/:id/attachments',
      {
        // Ends reading a too large body instead of keeping it.
        bodyLimit: ATTACHMENT_LIMITS.bytes,
        preHandler: upload.rateLimit({ max: 60, timeWindow: '1 minute' }),
        errorHandler: (error, request, reply) =>
          errorHandler(
            error.code === 'FST_ERR_CTP_BODY_TOO_LARGE' ? tooLarge() : error,
            request,
            reply,
          ),
      },
      async (request, reply) => {
        const { card } = findCard(ctx, request.params.id);
        const { name } = parse(nameQuery, request.query);
        if (!Buffer.isBuffer(request.body)) {
          throw new AppError(400, 'attachments.empty', 'Die Datei fehlt.');
        }
        const attachment = addAttachment(ctx, card, actorOf(request), name, request.body);
        return reply.status(201).send({ attachment });
      },
    );
  });

  app.get<Id>('/api/cards/:id/attachments', async (request) => {
    const { card } = findCard(ctx, request.params.id);
    return { attachments: listAttachments(ctx, card.id) };
  });

  app.get<Id>('/api/attachments/:id', async (request, reply) => {
    const row = getAttachment(ctx, request.params.id);
    return sendFile(reply, row.filename, row.mime_type, attachmentData(ctx, row));
  });

  app.delete<Id>('/api/attachments/:id', async (request, reply) => {
    const row = getAttachment(ctx, request.params.id);
    const { card } = findCard(ctx, row.card_id);
    deleteAttachment(ctx, card, actorOf(request), row);
    return reply.status(204).send();
  });

  app.get<{ Params: { id: string; attachment: string } }>(
    '/api/runs/:id/attachments/:attachment',
    { config: { scopes: ['runner'] } },
    async (request, reply) => {
      const token = request.auth?.kind === 'token' ? request.auth.token : null;
      const runner = token && ctx.repos.runners.list().find((r) => r.token_id === token.id);
      if (!runner) {
        throw new AppError(403, 'runners.token_required', 'Runner brauchen ein API-Token.');
      }
      const { epoch } = parse(epochQuery, request.query);
      const { id, attachment } = request.params;
      const data = readRunAttachment(ctx, runner.id, id, attachment, epoch);
      return sendFile(reply, 'attachment', 'application/octet-stream', data);
    },
  );
};

export default attachments;
