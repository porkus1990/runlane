import { idSchema, type Actor } from '@werkbank/shared';
import { z } from 'zod';
import { cardRef, findCard } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { client, digest, invalid, stale } from './http.ts';
import { linkFor } from './links.ts';
import { source } from './sources.ts';

// The receipt index contains routing metadata only. It also works when access to the
// original account was lost or the ticket changed after delivery.
const receipts = z.array(
  z.object({
    operation: z.string(),
    ref: z.string(),
    card: idSchema,
    provider: z.string(),
    target: z.string(),
    time: z.string(),
  }),
);
const indexKey = 'flow.unresolved';
export const pending = (ctx: AppContext) =>
  receipts.parse(ctx.repos.settings.findByKey(indexKey)?.value ?? []);
export function settle(ctx: AppContext, operation: string, performed: boolean) {
  ctx.db.transaction(
    () => {
      ctx.repos.settings.setValue('flow.send.' + operation, performed ? 'done' : 'released');
      ctx.repos.settings.setValue(
        indexKey,
        pending(ctx).filter((item) => item.operation !== operation),
      );
    },
    { behavior: 'immediate' },
  );
}
export const message = z.strictObject({
  connection: idSchema,
  card: z.string().trim().min(1).max(128),
  text: z.string().trim().min(1).max(1800),
  channel: z.string().max(180).optional(),
  team: z.string().max(64).optional(),
  thread: z.string().max(64).optional(),
});
export type Message = z.infer<typeof message>;
export async function compose(ctx: AppContext, actor: Actor, input: Message) {
  const { card, project } = findCard(ctx, input.card);
  const c = client(ctx, input.connection, actor);
  const { type, name } = c.conn;
  const ref = cardRef(project, card);
  const target = [name, type];
  const link = linkFor(ctx, card.id);
  const lines = [ref, input.text];
  let ticket = '';
  if (type === 'jira' || type === 'linear') {
    if (input.channel !== undefined || input.thread !== undefined || input.team !== undefined)
      throw invalid();
    if (!link || link.connection !== input.connection || link.stamp !== c.stamp) throw stale();
    const data = await source(ctx, input.connection, actor, link.item);
    if (data.id !== link.item || data.version !== link.version || digest(data) !== link.remote)
      throw stale();
    ticket = link.item;
    target.push(data.key, data.url);
    if (card.pr) {
      const url = new URL(card.pr.url);
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
        throw invalid();
      lines.push('PR #' + card.pr.number + ' · ' + card.pr.state + ' · ' + url.href);
    }
  } else {
    if (type === 'slack') {
      if (input.team !== undefined) throw invalid();
      if (
        !/^[CGD][A-Z0-9]{7,20}$/.test(input.channel ?? '') ||
        !/^\d{10,13}\.\d{6}$/.test(input.thread ?? '')
      )
        throw invalid();
    } else if (type === 'teams') {
      if (
        !z.uuid().safeParse(input.team).success ||
        !/^19:[a-z0-9_-]+@thread\.(?:tacv2|skype)$/i.test(input.channel ?? '') ||
        !/^\d{10,20}$/.test(input.thread ?? '')
      )
        throw invalid();
      target.push(input.team!);
    } else throw invalid();
    target.push(input.channel!, input.thread!);
    lines.push(ctx.config.publicUrl + '/tasks/' + project.slug + '/' + ref);
  }
  const text = lines.join('\n');
  if (ctx.redactor.redact(text) !== text) throw invalid();
  c.fresh();
  const now = findCard(ctx, card.id);
  if (
    now.project.archived ||
    now.card.archived ||
    digest(card) !== digest(now.card) ||
    digest(project) !== digest(now.project)
  )
    throw stale();
  const operation = digest([
    type,
    card.id,
    ticket,
    input.team ?? '',
    input.channel ?? '',
    input.thread ?? '',
    text,
  ]);
  const key = 'flow.send.' + operation;
  const review = !!project.defaults.independent_approval;
  const preview = { text, target: target.join(' · '), project: project.id, review, operation, ref };
  const hash = digest([
    actor,
    preview,
    c.stamp,
    card.updated_at,
    ctx.repos.settings.findByKey(key)?.updated_at,
  ]);
  const state = ctx.repos.settings.findByKey(key)?.value;
  return {
    preview: {
      ...preview,
      hash,
      state: state === 'done' ? 'done' : state === 'pending' ? 'pending' : 'ready',
    },
    async deliver(approvedBy: Actor) {
      c.fresh();
      if (
        digest(ctx.repos.cards.get(card.id)) !== digest(card) ||
        digest(ctx.repos.projects.get(project.id)) !== digest(project) ||
        digest(linkFor(ctx, card.id)) !== digest(link)
      )
        throw stale();
      if (state === 'done') return { state: 'done' };
      if (state === 'pending' || ctx.repos.settings.findByKey(key)?.value !== state) throw stale();
      if (review && actor === approvedBy) throw stale();
      // Durable reservation precedes every outbound write. Ambiguous failures require reconciliation even after restart.
      ctx.db.transaction(
        () => {
          const waiting = pending(ctx);
          if (waiting.some((item) => item.card === card.id && item.provider === type))
            throw new AppError(409, 'flows.unknown', 'Zuerst den unklaren Versand prüfen.');
          ctx.repos.settings.setValue(indexKey, [
            ...waiting,
            {
              operation,
              ref,
              card: card.id,
              provider: type,
              target: ctx.redactor.redact(preview.target),
              time: new Date().toISOString(),
            },
          ]);
          ctx.repos.settings.setValue(key, 'pending');
          ctx.repos.auditLog.create({
            action: 'flow.reserved',
            actor,
            target: card.id,
            details: { operation, provider: type, approvedBy },
          });
        },
        { behavior: 'immediate' },
      );
      try {
        switch (type) {
          case 'linear':
            z.object({
              data: z.object({ commentCreate: z.object({ success: z.literal(true) }) }),
              errors: z.array(z.unknown()).max(0).optional(),
            }).parse(
              await c.call('', {
                write: true,
                body: {
                  query:
                    'mutation RunlaneComment($input:CommentCreateInput!){commentCreate(input:$input){success}}',
                  variables: { input: { issueId: ticket, body: text } },
                },
              }),
            );
            break;
          case 'jira':
            z.object({ id: z.string().min(1) }).parse(
              await c.call('/issue/' + ticket + '/comment', {
                write: true,
                body: {
                  body: {
                    type: 'doc',
                    version: 1,
                    content: text.split('\n').map((line) => ({
                      type: 'paragraph',
                      content: line ? [{ type: 'text', text: line }] : [],
                    })),
                  },
                },
              }),
            );
            break;
          case 'slack':
            z.object({ ok: z.literal(true), ts: z.string().min(1) }).parse(
              await c.call('/chat.postMessage', {
                write: true,
                body: {
                  channel: input.channel,
                  thread_ts: input.thread,
                  text,
                  mrkdwn: false,
                  unfurl_links: false,
                  unfurl_media: false,
                  link_names: false,
                },
              }),
            );
            break;
          case 'teams':
            z.object({ id: z.string().min(1) }).parse(
              await c.call(
                '/teams/' +
                  input.team +
                  '/channels/' +
                  encodeURIComponent(input.channel!) +
                  '/messages/' +
                  input.thread +
                  '/replies',
                { write: true, body: { body: { contentType: 'text', content: text } } },
              ),
            );
            break;
          default:
            throw invalid();
        }
        settle(ctx, operation, true);
        ctx.repos.auditLog.create({
          action: 'flow.sent',
          actor: approvedBy,
          target: card.id,
          details: { operation, provider: type },
        });
        return { state: 'done' };
      } catch (error) {
        if (error instanceof AppError && error.code === 'flows.rejected') {
          settle(ctx, operation, false);
          ctx.repos.auditLog.create({
            action: 'flow.rejected',
            actor: approvedBy,
            target: card.id,
            details: { operation, provider: type },
          });
          throw error;
        }
        throw new AppError(
          409,
          'flows.unknown',
          'Versand unklar. Vor Wiederholung beim Empfänger prüfen.',
        );
      }
    },
  };
}
