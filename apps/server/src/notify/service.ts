/**
 * Notifications (AP 3.5): "waiting for you", "done" and "failed". The text holds only a fixed
 * headline, the card reference and the card title; requests, questions, results and errors stay in
 * the app.
 */
import { isFinalStatus, type Run, type ServerEvent } from '@werkbank/shared';
import { CONTINUED, onApproval } from '../approvals/store.ts';
import { cardRef } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { sendMail, sendNtfy, sendPush, SendError, type Message } from './channels.ts';
import { readDevices, readSettings, type NotifyEvent } from './settings.ts';

export type Channel = 'push' | 'ntfy' | 'email';

export interface Result {
  channel: Channel;
  ok: boolean;
  error?: string;
}

const HEADLINES = {
  approval: 'Freigabe nötig',
  question: 'Rückfrage wartet',
  done: 'Lauf fertig',
  failed: 'Lauf fehlgeschlagen',
};

type Kind = keyof typeof HEADLINES;

export function createNotifier(ctx: AppContext, log: (message: string) => void) {
  const { fetcher, lookup } = ctx;
  const running = new Set<Promise<unknown>>();
  const seen = new Set<string>();

  async function deliver(message: Message): Promise<Result[]> {
    const { ntfy, email } = readSettings(ctx);
    const channels: [Channel, boolean, () => Promise<void>][] = [
      ['push', readDevices(ctx).length > 0, () => sendPush(ctx, fetcher, lookup, message)],
      ['ntfy', ntfy.enabled, () => sendNtfy(ctx, fetcher, ntfy, message)],
      ['email', email.enabled, () => sendMail(ctx, email, message)],
    ];
    return Promise.all(
      channels
        .filter(([, active]) => active)
        .map(async ([channel, , send]): Promise<Result> => {
          try {
            await send();
            return { channel, ok: true };
          } catch (error) {
            const reason = error instanceof SendError ? error.message : 'Unbekannter Fehler.';
            log(`Benachrichtigung über ${channel} nicht zugestellt: ${reason}`);
            return { channel, ok: false, error: reason };
          }
        }),
    );
  }

  function track(work: Promise<unknown>): void {
    const tracked = work
      .catch(() => log('Benachrichtigung nicht zugestellt.'))
      .finally(() => running.delete(tracked));
    running.add(tracked);
  }

  function notify(event: NotifyEvent, kind: Kind, ref: string, title: string, path: string): void {
    if (!readSettings(ctx).events[event]) return;
    const text = ctx.redactor.redact(title).replace(/\s+/g, ' ').trim();
    const short = text.length > 100 ? `${text.slice(0, 99)}…` : text;
    track(deliver({ title: `Runlane: ${HEADLINES[kind]}`, body: `${ref}: ${short}`, path }));
  }

  function runChanged(run: Run): void {
    const key = `${run.id}:${run.status}`;
    if (seen.has(key)) return;
    if (run.status !== 'needs_input' && !isFinalStatus(run.status)) return;
    seen.add(key);
    // Later: an automatic retry is enqueued right after the failed run was published.
    setImmediate(() => {
      const card = ctx.repos.cards.get(run.card_id);
      if (!card) return;
      const ref = cardRef(ctx.repos.projects.get(card.project_id)!, card);
      const path = `/runs/${run.id}`;
      if (run.status === 'needs_input') {
        notify('waiting', 'question', ref, card.title, path);
      } else if (run.status === 'succeeded') {
        // An answered question or decided approval only continues the work.
        if (!CONTINUED.includes(run.exit_reason ?? '')) {
          notify('done', 'done', ref, card.title, path);
        }
      } else if (run.status === 'failed' || run.status === 'timed_out') {
        const retried = ctx.repos.runs
          .listByCard(card.id)
          .some((other) => other.parent_run_id === run.id);
        if (!retried) notify('failed', 'failed', ref, card.title, path);
      }
    });
  }

  const stopApprovals = onApproval(ctx, (notice) => {
    if (notice.type !== 'requested') return;
    notify('waiting', 'approval', notice.card_ref, notice.card_title, notice.path);
  });
  const stopRuns = ctx.events.subscribe({
    send: (event: ServerEvent) => {
      if (event.type === 'run.updated') runChanged((event.data as { run: Run }).run);
    },
    close: () => {},
  });

  return {
    /** Sends a test message over every active channel. */
    test: () =>
      deliver({
        title: 'Runlane: Testnachricht',
        body: 'Benachrichtigungen funktionieren.',
        path: '/settings',
      }),
    /** Resolves when everything noticed so far has been sent. */
    async idle(): Promise<void> {
      await new Promise((resolve) => setImmediate(resolve));
      await Promise.all(running);
    },
    stop(): void {
      stopApprovals();
      stopRuns();
    },
  };
}
