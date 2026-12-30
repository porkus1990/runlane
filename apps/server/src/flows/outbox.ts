import { newId } from '@runlane/db';
import { idSchema, type Actor } from '@runlane/shared';
import { z } from 'zod';
import { cardRef, findCard } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import {
  boundDiscord,
  discordClosed,
  discordDisabled,
  discordReadDenied,
  discordTooLong,
  discordWriteDenied,
  inspectDiscord,
  postDiscord,
} from './discord.ts';
import { client, digest, invalid, stale } from './http.ts';
import { azureBlocked, azureCommentPath, inspectAzure } from './azure.ts';
import { azureReviewInput } from './azure-input.ts';
import { azureNumber } from '../connections/azure.ts';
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
const attemptSchema = z.object({
  id: idSchema,
  previous: idSchema.nullable(),
  project: idSchema,
  connection: idSchema,
  revision: z.string(),
  ticket: z.string(),
  destination: z.string(),
  content: z.string(),
  approval: z.string(),
  state: z.enum(['sending', 'unknown', 'done', 'rejected']),
  reconcileAfter: z.number(),
});
type Attempt = z.infer<typeof attemptSchema>;
const attemptKey = (operation: string) => 'flow.attempt.' + operation;
function attemptFor(ctx: AppContext, operation: string) {
  const row = ctx.repos.settings.findByKey(attemptKey(operation));
  return row ? attemptSchema.parse(row.value) : undefined;
}
const unknownDelivery = () =>
  new AppError(409, 'flows.unknown', 'Versand unklar. Vor Wiederholung beim Empfänger prüfen.');

function settle(
  ctx: AppContext,
  operation: string,
  actor: Actor,
  evidence: {
    kind: 'receipt' | 'rejected' | 'manual';
    value: string;
    performed: boolean;
    discord?: { messageId: string; runlaneUrl: string };
  },
  expected?: Attempt,
) {
  ctx.db.transaction(
    () => {
      const key = 'flow.send.' + operation;
      const attempt = attemptFor(ctx, operation);
      const item = pending(ctx).find((row) => row.operation === operation);
      if (
        !item ||
        ctx.repos.settings.findByKey(key)?.value !== 'pending' ||
        digest(attempt) !== digest(expected)
      )
        throw stale();
      const state = evidence.performed ? 'done' : 'released';
      ctx.repos.settings.setValue(key, state);
      if (attempt)
        ctx.repos.settings.setValue(attemptKey(operation), {
          ...attempt,
          state: evidence.performed ? 'done' : 'rejected',
        });
      ctx.repos.settings.setValue(
        indexKey,
        pending(ctx).filter((row) => row.operation !== operation),
      );
      ctx.repos.auditLog.create({
        action:
          evidence.kind === 'manual'
            ? 'flow.reconciled'
            : evidence.performed
              ? 'flow.sent'
              : 'flow.rejected',
        actor,
        target: item.card,
        details: { operation, attempt: attempt?.id, provider: item.provider, evidence },
      });
    },
    { behavior: 'immediate' },
  );
}

export const reconcileInput = z.union([
  z.strictObject({ operation: z.string().regex(/^[0-9a-f]{64}$/), check: z.literal(true) }),
  z.strictObject({
    operation: z.string().regex(/^[0-9a-f]{64}$/),
    performed: z.boolean(),
    reason: z.string().trim().min(8).max(500),
  }),
]);

export function inbox(ctx: AppContext) {
  return pending(ctx).flatMap((item) => {
    const attempt = attemptFor(ctx, item.operation);
    if (attempt?.state === 'sending' && attempt.reconcileAfter > Date.now()) return [];
    return [
      {
        ...item,
        state: 'unknown',
        role: 'owner',
        check: item.provider === 'jira' && !!attempt,
        legacy: !attempt,
      },
    ];
  });
}

const jiraProperty = 'runlane.delivery';
const jiraEvidence = (attempt: Attempt) => ({ id: attempt.id, content: attempt.content });
const jiraEvidenceSchema = z.strictObject({ id: idSchema, content: z.string() });
export async function reconcile(
  ctx: AppContext,
  actor: Actor,
  data: z.infer<typeof reconcileInput>,
  assertAccess: () => void,
) {
  const { operation } = data;
  const item = inbox(ctx).find((row) => row.operation === operation);
  if (!item) throw stale();
  const attempt = attemptFor(ctx, operation);
  if ('performed' in data) {
    // Missing or unreadable provider receipts cannot establish that a write did not happen.
    if (attempt && !data.performed) throw unknownDelivery();
    assertAccess();
    settle(
      ctx,
      operation,
      actor,
      {
        kind: 'manual',
        value: ctx.redactor.redact(data.reason),
        performed: data.performed,
      },
      attempt,
    );
    return { state: data.performed ? 'done' : 'released' };
  }
  if (!attempt || !item.check) throw unknownDelivery();
  const c = client(ctx, attempt.connection, actor);
  if (c.stamp !== attempt.revision) throw stale();
  const schema = z.object({
    comments: z.array(
      z.object({
        id: z.string().min(1).max(128),
        properties: z.array(z.object({ key: z.string(), value: z.unknown() })).optional(),
      }),
    ),
    startAt: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  });
  let startAt = 0;
  for (let page = 0; page < 5; page++) {
    const result = schema.safeParse(
      await c.call(
        `/issue/${encodeURIComponent(attempt.ticket)}/comment?expand=properties&maxResults=50&startAt=${startAt}`,
      ),
    );
    if (!result.success || result.data.startAt !== startAt) break;
    const { comments, total } = result.data;
    const receipt = comments.find((comment) =>
      comment.properties?.some(
        (property) =>
          property.key === jiraProperty &&
          digest(jiraEvidenceSchema.safeParse(property.value).data) ===
            digest(jiraEvidence(attempt)),
      ),
    );
    if (receipt) {
      assertAccess();
      settle(
        ctx,
        operation,
        actor,
        { kind: 'receipt', value: digest(receipt.id), performed: true },
        attempt,
      );
      return { state: 'done' };
    }
    startAt += comments.length;
    if (!comments.length || startAt >= total) break;
  }
  throw unknownDelivery();
}
export const message = z.strictObject({
  connection: idSchema,
  card: z.string().trim().min(1).max(128),
  text: z.string().trim().min(1).max(1800),
  channel: z.string().max(180).optional(),
  team: z.string().max(64).optional(),
  thread: z.string().max(64).optional(),
  azure: azureReviewInput.optional(),
});
export type Message = z.infer<typeof message>;
export async function compose(ctx: AppContext, actor: Actor, input: Message, statusOnly = false) {
  const { card, project } = findCard(ctx, input.card);
  const c = client(ctx, input.connection, actor);
  const { type, name } = c.conn;
  if (input.azure && type !== 'azure_devops') throw invalid();
  const ref = cardRef(project, card);
  const target = [name, type];
  const link = linkFor(ctx, card.id);
  const lines = [ref, input.text];
  const runlaneUrl = ctx.config.publicUrl + '/tasks/' + project.slug + '/' + ref;
  let destinationProof: Awaited<ReturnType<typeof inspectDiscord>> | undefined;
  let ticket = '';
  let azure: Awaited<ReturnType<typeof inspectAzure>> | undefined;
  if (type === 'azure_devops') {
    if (
      !input.azure ||
      input.channel !== undefined ||
      input.thread !== undefined ||
      input.team !== undefined
    )
      throw invalid();
    azure = await inspectAzure(ctx, actor, card.id, input.azure, c);
    const { evidence } = azure;
    if (!evidence.ready) throw azureBlocked();
    ticket = String(evidence.workItem);
    target.push(ticket);
    lines.push(runlaneUrl, evidence.pullRequestUrl, evidence.commit);
  } else if (type === 'jira' || type === 'linear') {
    if (input.channel !== undefined || input.thread !== undefined || input.team !== undefined)
      throw invalid();
    if (!link || link.connection !== input.connection || link.stamp !== c.stamp) throw stale();
    const data = await source(ctx, input.connection, actor, link.item);
    if (data.id !== link.item || data.version !== link.version || digest(data) !== link.remote)
      throw stale();
    ticket = link.item;
    target.push(data.key, data.url);
    if (card.pr && !statusOnly) {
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
    } else if (type === 'discord') {
      if (input.team !== undefined || input.channel !== undefined) throw invalid();
      const scope = boundDiscord(c);
      if (scope.project !== project.id) throw discordReadDenied();
      if (!scope.replies) throw discordDisabled();
      const cardUrl = URL.parse(runlaneUrl);
      if (
        !cardUrl ||
        !['https:', 'http:'].includes(cardUrl.protocol) ||
        cardUrl.username ||
        cardUrl.password ||
        cardUrl.search ||
        cardUrl.hash
      )
        throw invalid();
      const permissions = await inspectDiscord(c, input.thread ?? '');
      if (permissions.archived || permissions.locked) throw discordClosed();
      if (!permissions.reply) throw discordWriteDenied();
      destinationProof = permissions;
      target.push(scope.guild, scope.channel);
    } else throw invalid();
    if (input.channel) target.push(input.channel);
    target.push(input.thread!);
    lines.push(runlaneUrl);
  }
  const text = lines.join('\n');
  if (type === 'discord' && text.length > 2000) throw discordTooLong();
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
  const previous = attemptFor(ctx, operation);
  const entry = ctx.repos.settings.findByKey(key);
  const hash = digest([
    actor,
    preview,
    c.stamp,
    card,
    project,
    link,
    entry,
    previous?.id,
    ...(destinationProof ? [destinationProof] : []),
    ...(azure ? [azure.evidence, azure.stamp] : []),
  ]);
  const state = entry?.value;
  return {
    preview: {
      ...preview,
      hash,
      state: state === 'done' ? 'done' : state === 'pending' ? 'pending' : 'ready',
    },
    async deliver(approvedBy: Actor) {
      c.fresh();
      azure?.fresh();
      if (
        digest(ctx.repos.cards.get(card.id)) !== digest(card) ||
        digest(ctx.repos.projects.get(project.id)) !== digest(project) ||
        digest(linkFor(ctx, card.id)) !== digest(link)
      )
        throw stale();
      if (state === 'done') return { state: 'done' };
      if (state === 'pending') throw stale();
      if (review && actor === approvedBy) throw stale();
      const attempt: Attempt = {
        id: newId(),
        previous: previous?.id ?? null,
        project: project.id,
        connection: input.connection,
        revision: c.stamp,
        ticket,
        destination: digest([type, ticket, input.team, input.channel, input.thread]),
        content: digest(text),
        approval: hash,
        state: 'sending',
        reconcileAfter: Date.now() + 30_000,
      };
      // Durable reservation precedes every outbound write. Ambiguous failures require reconciliation even after restart.
      ctx.db.transaction(
        () => {
          if (
            digest(ctx.repos.settings.findByKey(key)) !== digest(entry) ||
            attemptFor(ctx, operation)?.id !== previous?.id
          )
            throw stale();
          const waiting = pending(ctx);
          if (waiting.some((item) => item.card === card.id && item.provider === type))
            throw unknownDelivery();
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
          ctx.repos.settings.setValue(attemptKey(operation), attempt);
          ctx.repos.auditLog.create({
            action: 'flow.reserved',
            actor,
            target: card.id,
            details: { operation, provider: type, approvedBy, attempt },
          });
        },
        { behavior: 'immediate' },
      );
      try {
        let receipt: string | undefined;
        let discord: { messageId: string; runlaneUrl: string } | undefined;
        switch (type) {
          case 'azure_devops': {
            const response = z
              .object({ id: azureNumber, workItemId: azureNumber })
              .parse(await c.call(azureCommentPath(ticket), { write: true, body: { text } }));
            if (response.workItemId !== Number(ticket)) throw stale();
            receipt = String(response.id);
            break;
          }
          case 'linear':
            receipt = z
              .object({
                data: z.object({
                  commentCreate: z.object({
                    success: z.literal(true),
                    comment: z.object({ id: z.string().min(1) }).optional(),
                  }),
                }),
                errors: z.array(z.unknown()).max(0).optional(),
              })
              .parse(
                await c.call('', {
                  write: true,
                  body: {
                    query:
                      'mutation RunlaneComment($input:CommentCreateInput!){commentCreate(input:$input){success comment{id}}}',
                    variables: { input: { issueId: ticket, body: text } },
                  },
                }),
              ).data.commentCreate.comment?.id;
            break;
          case 'jira':
            receipt = z.object({ id: z.string().min(1) }).parse(
              await c.call('/issue/' + encodeURIComponent(ticket) + '/comment', {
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
                  properties: [{ key: jiraProperty, value: jiraEvidence(attempt) }],
                },
              }),
            ).id;
            break;
          case 'slack':
            receipt = z.object({ ok: z.literal(true), ts: z.string().min(1) }).parse(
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
            ).ts;
            break;
          case 'teams':
            receipt = z
              .object({ id: z.string().min(1) })
              .parse(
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
              ).id;
            break;
          case 'discord':
            receipt = await postDiscord(c, input.thread!, text, operation, destinationProof!.bot);
            discord = { messageId: receipt, runlaneUrl };
            break;
          default:
            throw invalid();
        }
        settle(
          ctx,
          operation,
          approvedBy,
          {
            kind: 'receipt',
            value: receipt ? digest(receipt) : 'provider-confirmed',
            performed: true,
            ...(discord && { discord }),
          },
          attempt,
        );
        return { state: 'done', ...(discord && { discord }) };
      } catch (error) {
        if (
          error instanceof AppError &&
          [
            'flows.rejected',
            'flows.discord_auth',
            'flows.discord_rate',
            'flows.azure_auth',
            'flows.azure_rate',
          ].includes(error.code)
        ) {
          settle(
            ctx,
            operation,
            approvedBy,
            {
              kind: 'rejected',
              value: error.code,
              performed: false,
            },
            attempt,
          );
          throw error;
        }
        ctx.db.transaction(
          () => {
            if (digest(attemptFor(ctx, operation)) === digest(attempt))
              ctx.repos.settings.setValue(attemptKey(operation), { ...attempt, state: 'unknown' });
          },
          { behavior: 'immediate' },
        );
        throw unknownDelivery();
      }
    },
  };
}
