/**
 * Notifications (AP 3.5): "waiting for you", "done" and "failed". The text holds only a fixed
 * headline, the card reference and the card title; requests, questions, results and errors stay in
 * the app.
 */
import type { DeliveryChannel, DeliveryEventKind, DeliveryRow } from '@runlane/db';
import type { ErrLog } from '../log.ts';
import { isFinalStatus, type Run, type ServerEvent } from '@runlane/shared';
import { CONTINUED, onApproval } from '../approvals/store.ts';
import { onParked, PARKED_EXPIRED } from '../runs/parked.ts';
import { cardRef } from '../board/common.ts';
import { NOT_COMPLETED } from '../runs/common.ts';
import type { AppContext } from '../context.ts';
import { sendMail, sendNtfy, sendPush, SendError, type Message } from './channels.ts';
import { createDeliveryQueue, type Refs } from './delivery.ts';
import { orderNotices, isOrderNotice, deferPush } from './orders.ts';
import { firstOwner } from './prefs.ts';
import { ALERTS, HEADLINES, TEST_MESSAGE, type AlertCode } from './texts.ts';
import { mayReceive, pushRecipients } from './recipients.ts';
import { readSettings, type NotifyEvent } from './settings.ts';

export type Channel = DeliveryChannel;

export interface Result {
  channel: Channel;
  ok: boolean;
  error?: string;
  /** Fixed reason, for a view in another language than the words of `error`. */
  code?: string;
}

export type { AlertCode };

export interface NotifierOptions {
  now?: () => number;
  random?: () => number;
}

export function createNotifier(ctx: AppContext, log: ErrLog, options: NotifierOptions = {}) {
  const { fetcher, pushFetcher, lookup } = ctx;
  const orders = orderNotices(ctx, options.now ?? Date.now);
  const running = new Set<Promise<unknown>>();
  const seen = new Set<string>();

  const language = () => readSettings(ctx).language;

  /** The channels of the instance that are switched on right now; push belongs to accounts. */
  function active(): Exclude<Channel, 'push'>[] {
    const { ntfy, email } = readSettings(ctx);
    return [
      ...(ntfy.enabled ? (['ntfy'] as const) : []),
      ...(email.enabled ? (['email'] as const) : []),
    ];
  }

  /** Rows from before devices belonged to accounts went to the owner's devices. */
  const receiver = (row: { user_id: string | null }) => row.user_id ?? firstOwner(ctx);

  async function transport(channel: Channel, message: Message, userId?: string): Promise<void> {
    const { ntfy, email } = readSettings(ctx);
    // Switched off since the message was queued: nothing is sent behind the owner's back.
    const on =
      channel === 'push'
        ? userId !== undefined && ctx.repos.pushDevices.listByUser(userId).length > 0
        : active().includes(channel);
    if (!on) throw new SendError('Der Kanal ist ausgeschaltet.', 'not_configured');
    if (channel === 'push') return sendPush(ctx, pushFetcher, lookup, message, userId!);
    if (channel === 'ntfy') return sendNtfy(ctx, fetcher, ntfy, message);
    return sendMail(ctx, email, message);
  }

  /** Direct send without log (test message): the answer shows the reason to the caller. */
  async function deliver(message: Message, userId: string): Promise<Result[]> {
    const own: Channel[] = ctx.repos.pushDevices.listByUser(userId).length > 0 ? ['push'] : [];
    return Promise.all(
      [...own, ...active()].map(async (channel): Promise<Result> => {
        try {
          await transport(channel, message, userId);
          return { channel, ok: true };
        } catch (error) {
          const reason = error instanceof SendError ? error.message : 'Unbekannter Fehler.';
          log(
            `Benachrichtigung über ${channel} nicht zugestellt (${error instanceof SendError ? error.code : 'internal'}).`,
          );
          const code = error instanceof SendError ? error.code : 'internal';
          return { channel, ok: false, error: reason, code };
        }
      }),
    );
  }

  /** Rebuilds the text of a logged delivery from its references (the log stores none). */
  function render(row: DeliveryRow): Message | null {
    if (isOrderNotice(row)) return orders.message(row);
    if (row.event_kind === 'alert') {
      const alert = ALERTS[row.alert_code as AlertCode] as (typeof ALERTS)[AlertCode] | undefined;
      return alert ? { ...alert[language()], path: '/settings' } : null;
    }
    const card = row.card_id ? ctx.repos.cards.get(row.card_id) : undefined;
    const project = card ? ctx.repos.projects.get(card.project_id) : undefined;
    if (!card || !project) return null;
    const path = row.approval_id
      ? `/approvals/${row.approval_id}`
      : row.run_id
        ? `/runs/${row.run_id}`
        : '/settings';
    const run = row.event_kind === 'failed' && row.run_id && ctx.repos.runs.get(row.run_id);
    const kind = run && run.exit_reason === NOT_COMPLETED ? 'unfinished' : row.event_kind;
    return message(kind, cardRef(project, card), card.title, path);
  }

  function message(
    kind: keyof (typeof HEADLINES)['de'],
    ref: string,
    title: string,
    path: string,
  ): Message {
    const text = ctx.redactor.redact(title).replace(/\s+/g, ' ').trim();
    const short = text.length > 100 ? `${text.slice(0, 99)}…` : text;
    return { title: `Runlane: ${HEADLINES[language()][kind]}`, body: `${ref}: ${short}`, path };
  }

  /** Asked before every attempt: access and choice may have changed since the message was queued. */
  function allowed(row: DeliveryRow): boolean {
    if (isOrderNotice(row)) return !!orders.message(row);
    if (row.channel !== 'push') return true;
    const userId = receiver(row);
    return !!userId && mayReceive(ctx, userId, { ...row, kind: row.event_kind });
  }

  const queue = createDeliveryQueue(
    ctx,
    {
      render,
      allowed,
      deferUntil: (row, now) => deferPush(ctx, row, now),
      send: (channel, message, row) =>
        transport(channel, message, channel === 'push' ? receiver(row) : undefined),
    },
    { ...options, log },
  );

  function track(work: Promise<unknown>): void {
    const tracked = work
      .catch((error: unknown) => log('Benachrichtigung nicht zugestellt', error))
      .finally(() => running.delete(tracked));
    running.add(tracked);
  }

  /**
   * Logs one delivery per channel of the instance and one per push recipient, then starts sending;
   * the message is built per attempt.
   */
  function notify(event: NotifyEvent, kind: DeliveryEventKind, refs: Refs): void {
    if (readSettings(ctx).events[event]) queue.enqueue(kind, active(), refs);
    for (const user_id of pushRecipients(ctx, { ...refs, kind })) {
      queue.enqueue(kind, ['push'], { ...refs, user_id });
    }
    track(queue.processDue());
  }

  // A retry or handoff may have replaced the current run by the time the
  // deferred callback executes. Its durable operation still belongs to the order.
  function managed(cardId: string, runId: string) {
    const orders = ctx.repos.automation;
    return orders.byCard(cardId)?.intent.run_id === runId || !!orders.operation('run:' + runId);
  }

  function runChanged(run: Run): void {
    const key = `${run.id}:${run.status}`;
    if (seen.has(key)) return;
    if (run.status !== 'needs_input' && !isFinalStatus(run.status)) return;
    seen.add(key);
    // Later: an automatic retry is enqueued right after the failed run was published.
    setImmediate(() => {
      // A runner success can still mean the order is waiting for evidence.
      // Only the order transition should announce its completion.
      if (managed(run.card_id, run.id)) return;
      const card = ctx.repos.cards.get(run.card_id);
      if (!card) return;
      const refs = { card_id: card.id, run_id: run.id };
      if (run.status === 'needs_input') {
        notify('waiting', 'question', refs);
      } else if (run.status === 'succeeded') {
        // An answered question or decided approval only continues the work.
        if (!CONTINUED.includes(run.exit_reason ?? '')) {
          notify('done', 'done', refs);
        }
      } else if (run.status === 'cancelled' && run.exit_reason === PARKED_EXPIRED) {
        // Expired while waiting (HL-5): reported like a failed run.
        notify('failed', 'failed', refs);
      } else if (run.status === 'failed' || run.status === 'timed_out') {
        const retried = ctx.repos.runs
          .listByCard(card.id)
          .some((other) => other.parent_run_id === run.id);
        if (!retried) notify('failed', 'failed', refs);
      }
    });
  }

  const stopApprovals = onApproval(ctx, (notice) => {
    if (notice.type !== 'requested') return;
    if (managed(notice.approval.card_id, notice.approval.run_id)) return;
    notify('waiting', 'approval', {
      card_id: notice.approval.card_id,
      run_id: notice.approval.run_id,
      approval_id: notice.approval.id,
    });
  });
  // The expiry itself is reported by `runChanged`; only the warning is sent from here.
  const stopParked = onParked(ctx, (notice) => {
    if (notice.type !== 'warning') return;
    if (managed(notice.run.card_id, notice.run.id)) return;
    notify('waiting', 'expiring', { card_id: notice.run.card_id, run_id: notice.run.id });
  });
  const stopRuns = ctx.events.subscribe({
    send: (event: ServerEvent) => {
      if (event.type === 'automation.updated') {
        const card = (event.data as { card_id?: string } | null)?.card_id;
        // The log row shares the order transaction. Dispatch only after commit.
        if (card && orders.enqueue(card, active())) setImmediate(() => track(queue.processDue()));
      }
      if (event.type === 'run.updated') runChanged((event.data as { run: Run }).run);
    },
    close: () => {},
  });

  return {
    /** Sends a test message over the instance channels and the caller's devices. */
    test: (userId: string) => deliver({ ...TEST_MESSAGE[language()], path: '/settings' }, userId),
    /** Operator alert (e.g. a failed backup); fixed text by code, sent when "failed" events are on. */
    alert(code: AlertCode): void {
      notify('failed', 'alert', { alert_code: code });
    },
    /** Sends what is due now; the timer calls this, a new instance after a restart continues. */
    processDue: () => queue.processDue(),
    /** Owner action: queue a failed or dead delivery again. */
    retry(id: string): boolean {
      const requeued = queue.retry(id);
      if (requeued) track(queue.processDue());
      return requeued;
    },
    /** Resolves when everything noticed so far has been sent. */
    async idle(): Promise<void> {
      await new Promise((resolve) => setImmediate(resolve));
      await Promise.all(running);
    },
    stop(): void {
      stopApprovals();
      stopParked();
      stopRuns();
    },
  };
}
