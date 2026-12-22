import { newId } from '@werkbank/db';
import { idSchema } from '@werkbank/shared';
import { z } from 'zod';
import { storeCard } from '../board/cards.ts';
import { apiCard, findProject } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { denied, digest, invalid, stale } from '../flows/http.ts';
import {
  calendarEvent,
  calendarWindow,
  definitiveRejection,
  eventPath,
  eventSchema,
  graphClock,
  graphMessage,
  inspectDraft,
  message,
  outlookClient,
  range,
  remoteId,
  scopes,
  unknown,
} from './outlook.ts';

const base = { connection: idSchema };
const source = { ...base, message: remoteId };
const appointment = {
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  subject: z.string().trim().min(1).max(255),
  attendees: z.array(z.email().max(254)).max(25),
};
export const actionInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('import'), ...source, project: idSchema }),
  z.strictObject({
    action: z.literal('draft'),
    ...source,
    recipient: z.email().max(254),
    subject: z.string().trim().min(1).max(255),
    content: z.string().trim().min(1).max(10_000),
  }),
  z.strictObject({ action: z.literal('send'), ...base, draft: remoteId }),
  z.strictObject({ action: z.literal('create'), ...base, ...appointment }),
  z.strictObject({
    action: z.literal('move'),
    ...base,
    event: remoteId,
    start: appointment.start,
    end: appointment.end,
  }),
  z.strictObject({ action: z.literal('cancel'), ...base, event: remoteId }),
]);
export type ActionInput = z.infer<typeof actionInput>;

const existingDraft = z.object({ source: remoteId, conversation: remoteId, contents: z.string() });
const draftKey = (account: string, id: string) => `outlook.draft.${digest([account, id])}`;
// Persist only provider receipts and creation times. Re-read the live draft and
// compare its approved payload before every preview and confirmation.
const receiptList = z.array(z.object({ id: remoteId, created: z.iso.datetime() }));
const indexKey = (connection: string, actor: string) =>
  'outlook.drafts.' + digest([connection, actor]);
export function savedDrafts(ctx: AppContext, connection: string, actor: string) {
  return receiptList.parse(ctx.repos.settings.findByKey(indexKey(connection, actor))?.value ?? []);
}
const lockKey = (account: string) => `outlook.pending.${account}`;
const writeKey = (operation: string) => `outlook.write.${operation}`;
const receiptSchema = z.object({ id: remoteId });
export const outlookCapabilities = {
  mail: {
    listTargets: ['inbox'],
    read: [scopes.mailRead],
    preview: ['import', 'draft', 'send'],
    execute: { draft: [scopes.draft], send: [scopes.send] },
    revoke: true,
    reconcile: false,
  },
  calendar: {
    listTargets: ['default'],
    read: [scopes.calendarRead],
    preview: ['create', 'move', 'cancel'],
    execute: {
      create: [scopes.calendarWrite],
      move: [scopes.calendarWrite],
      cancel: [scopes.calendarWrite],
    },
    revoke: true,
    reconcile: false,
  },
} as const;
export const pending = (ctx: AppContext, account: string) =>
  ctx.repos.settings.findByKey(lockKey(account))?.value ?? null;

async function deliver<T>(
  ctx: AppContext,
  account: string,
  operation: string,
  actor: string,
  action: string,
  stamp: string,
  callback: () => Promise<T>,
  finish?: (result: T) => void,
) {
  const attempt = newId();
  const entry = { operation: attempt, action, stamp, time: new Date().toISOString() };
  ctx.db.transaction(
    () => {
      if (pending(ctx, account)) throw unknown();
      if (ctx.repos.settings.findByKey(writeKey(operation))?.value === 'accepted') throw stale();
      ctx.repos.settings.setValue(lockKey(account), entry);
      ctx.repos.auditLog.create({
        action: 'outlook.reserved',
        actor,
        target: attempt,
        details: { action, operation },
      });
    },
    { behavior: 'immediate' },
  );
  try {
    const result = await callback();
    ctx.db.transaction(
      () => {
        finish?.(result);
        ctx.repos.settings.setValue(writeKey(operation), 'accepted');
        ctx.repos.settings.setValue(lockKey(account), null);
        ctx.repos.auditLog.create({
          action: 'outlook.accepted',
          actor,
          target: attempt,
          details: { action, operation },
        });
      },
      { behavior: 'immediate' },
    );
    return result;
  } catch (error) {
    if (!definitiveRejection(error)) throw unknown();
    ctx.db.transaction(
      () => {
        ctx.repos.settings.setValue(lockKey(account), null);
        ctx.repos.auditLog.create({
          action: 'outlook.rejected',
          actor,
          target: attempt,
          details: { action, operation },
        });
      },
      { behavior: 'immediate' },
    );
    throw error;
  }
}

export async function planOutlook(
  ctx: AppContext,
  actor: string,
  input: ActionInput,
  assertAccess: () => void,
) {
  const mail = input.action === 'draft' || input.action === 'import' || input.action === 'send';
  const client = outlookClient(ctx, input.connection, actor, mail ? 'mail' : 'calendar');
  const draftOwner = digest([actor, input.connection, client.account]);
  const plan = <T>(preview: T) => ({ preview, stamp: digest([client.stamp, preview]) });
  async function write<T>(
    required: string,
    operationInput: unknown,
    commit: (token: string, operation: string) => Promise<T>,
    finish?: (result: T) => void,
  ) {
    const token = await client.authorize([required], `outlook.${input.action}`);
    assertAccess();
    client.fresh();
    const operation = digest([client.account, input.action, operationInput]);
    return deliver(
      ctx,
      client.account,
      operation,
      actor,
      input.action,
      client.stamp,
      () => commit(token, operation),
      finish,
    );
  }
  if (input.action === 'import' || input.action === 'draft') {
    const item = await message(client, input.message);
    if (item.id !== input.message) throw stale();
    if (input.action === 'import') {
      const project = findProject(ctx, input.project);
      if (project.archived) throw notFound();
      const column = ctx.repos.columns
        .listByProject(project.id)
        .find(
          (candidate) =>
            candidate.role === 'backlog' && candidate.trigger?.on_enter !== 'start_run',
        );
      if (!column) throw invalid();
      const title =
        ctx.redactor
          .redact(item.subject ?? '')
          .trim()
          .slice(0, 200) || 'Outlook';
      const preview = {
        action: input.action,
        project: project.name,
        title,
        excerpt: ctx.redactor.redact(item.bodyPreview ?? ''),
        version: digest([item, project, column]),
      };
      return {
        ...plan(preview),
        async execute() {
          assertAccess();
          client.fresh();
          const key = `outlook.source.${digest([project.id, input.connection, item.id])}`;
          const result = ctx.db.transaction(
            () => {
              if (
                digest(ctx.repos.projects.get(project.id)) !== digest(project) ||
                digest(ctx.repos.columns.get(column.id)) !== digest(column)
              )
                throw stale();
              const linked = z
                .object({ card: idSchema })
                .safeParse(ctx.repos.settings.findByKey(key)?.value).data;
              if (linked) {
                const current = ctx.repos.cards.get(linked.card);
                if (!current || current.archived || current.project_id !== project.id)
                  throw stale();
                return { card: apiCard(project, current), created: false };
              }
              const card = storeCard(
                ctx.repos,
                project,
                {
                  title,
                  body: 'Outlook · Microsoft Graph',
                  kind: 'research',
                  column_id: column.id,
                },
                actor,
                { provider: 'outlook', type: 'mail', id: item.id },
              );
              ctx.repos.settings.setValue(key, {
                card: card.id,
                conversation: item.conversationId,
                connection: input.connection,
                version: item.changeKey,
                stamp: client.stamp,
                time: new Date().toISOString(),
              });
              ctx.repos.auditLog.create({
                action: 'outlook.imported',
                actor,
                target: card.id,
                details: { connection: input.connection },
              });
              return { card: apiCard(project, card), created: true };
            },
            { behavior: 'immediate' },
          );
          if (result.created)
            ctx.events.publish({
              type: 'card.created',
              project_id: project.id,
              data: { card: result.card, actor },
            });
          return { state: 'imported', card: result.card.ref };
        },
      };
    }
    const payload = { recipient: input.recipient, subject: input.subject, content: input.content };
    if (digest(ctx.redactor.redactDeep(payload)) !== digest(payload)) throw invalid();
    await client.authorize([scopes.draft], 'outlook.draft.preview');
    return {
      ...plan({ action: input.action, ...payload, version: digest(item) }),
      async execute() {
        const draft = await write(
          scopes.draft,
          [item.id, payload],
          (token) =>
            client.request('/me/messages', token, receiptSchema, {
              method: 'POST',
              body: graphMessage(payload),
              expect: 201,
            }),
          ({ id }) => {
            ctx.repos.settings.setValue(indexKey(input.connection, actor), [
              { id, created: new Date().toISOString() },
              ...savedDrafts(ctx, input.connection, actor).filter((d) => d.id !== id),
            ]);
            ctx.repos.settings.setValue(draftKey(draftOwner, id), {
              source: item.id,
              conversation: item.conversationId,
              contents: digest(payload),
            });
          },
        );
        return { state: 'draft', draft: draft.id };
      },
    };
  }
  if (input.action === 'send') {
    const bound = existingDraft.safeParse(
      ctx.repos.settings.findByKey(draftKey(draftOwner, input.draft))?.value,
    ).data;
    if (!bound) throw notFound();
    const draft = await inspectDraft(client, input.draft);
    if (draft.id !== input.draft) throw stale();
    const { subject, content, recipient } = draft;
    const payload = { recipient, subject, content };
    if (digest(payload) !== bound.contents) throw stale();
    await client.authorize([scopes.send], 'outlook.send.preview');
    return {
      ...plan({ action: input.action, ...payload, version: draft.version }),
      async execute() {
        // sendMail delivers the exact reviewed fields even if another Outlook client edits the stored draft concurrently.
        await write(
          scopes.send,
          input.draft,
          (token) =>
            client.request('/me/sendMail', token, null, {
              method: 'POST',
              body: { message: graphMessage(payload), saveToSentItems: true },
              expect: 202,
            }),
          () => {
            ctx.repos.settings.setValue(
              indexKey(input.connection, actor),
              savedDrafts(ctx, input.connection, actor).filter((d) => d.id !== input.draft),
            );
            ctx.repos.settings.setValue(draftKey(draftOwner, input.draft), null);
          },
        );
        return { state: 'accepted' };
      },
    };
  }
  const current = input.action === 'create' ? undefined : await calendarEvent(client, input.event);
  const subject = input.action === 'create' ? input.subject : (current?.subject ?? '');
  const attendees =
    input.action === 'create'
      ? input.attendees
      : (current?.attendees.map((item) => item.emailAddress.address) ?? []);
  const dates =
    input.action === 'cancel'
      ? { start: current!.start.dateTime + 'Z', end: current!.end.dateTime + 'Z' }
      : { start: input.start, end: input.end };
  if (
    !range.safeParse(dates).success ||
    new Set(attendees.map((address) => address.toLowerCase())).size !== attendees.length
  )
    throw invalid();
  if (
    ctx.redactor.redact(subject) !== subject ||
    digest(ctx.redactor.redactDeep(attendees)) !== digest(attendees)
  )
    throw denied();
  const window = input.action === 'cancel' ? undefined : await calendarWindow(client, dates);
  if (window?.['@odata.nextLink'])
    throw new AppError(
      422,
      'outlook.window',
      'Zu viele Termine für die Vorschau. / Too many events for a complete preview.',
    );
  const conflicts = (window?.value ?? [])
    .filter((item) => item.id !== current?.id && !item.isCancelled && item.showAs !== 'free')
    .map((item) => ({
      start: item.start.dateTime + 'Z',
      end: item.end.dateTime + 'Z',
      status: item.showAs,
    }))
    .sort(
      (a, b) =>
        a.start.localeCompare(b.start) ||
        a.end.localeCompare(b.end) ||
        a.status.localeCompare(b.status),
    );
  await client.authorize([scopes.calendarWrite], `outlook.${input.action}.preview`);
  return {
    ...plan({
      action: input.action,
      subject,
      attendees,
      ...dates,
      timezone: 'UTC',
      conflicts,
      version: current?.['@odata.etag'],
    }),
    async execute() {
      const times = { start: graphClock(dates.start), end: graphClock(dates.end) };
      if (input.action === 'create') {
        const result = await write(
          scopes.calendarWrite,
          [subject, times, attendees],
          (token, operation) =>
            client.request('/me/events', token, receiptSchema, {
              method: 'POST',
              body: {
                subject,
                ...times,
                attendees: attendees.map((address) => ({
                  emailAddress: { address },
                  type: 'required',
                })),
                transactionId: operation,
              },
              expect: 201,
            }),
        );
        return { state: 'accepted', event: result.id };
      }
      if (!current?.['@odata.etag']) throw stale();
      const etag = current['@odata.etag'];
      const target = eventPath(current.id);
      if (input.action === 'move') {
        const result = await write(scopes.calendarWrite, [current.id, etag, times], (token) =>
          client.request(target, token, eventSchema, {
            method: 'PATCH',
            etag,
            body: times,
            expect: 200,
          }),
        );
        return { state: 'accepted', event: result.id };
      }
      await write(scopes.calendarWrite, [current.id, etag], (token) =>
        client.request(target, token, null, { method: 'DELETE', etag, expect: 204 }),
      );
      return { state: 'accepted' };
    },
  };
}
