/**
 * Delivery queue of notifications (HA-4). Every message to a channel is a row of
 * `notification_deliveries` first; attempts, retries with backoff and the dead-letter state live
 * in the database, so a restart continues where the server stopped (DoD 7). The rows hold no
 * message text: `render` rebuilds the message from the stored references on every attempt.
 */
import type { DeliveryChannel, DeliveryEventKind, DeliveryRow } from '@runlane/db';
import type { ErrLog } from '../log.ts';
import type { AppContext } from '../context.ts';
import { isTransient, SendError, type ErrorCode, type Message } from './channels.ts';

/** Factors of the base delay per retry: 30 s, 2 min, 10 min, 1 h, 6 h with the default base. */
const FACTORS = [1, 4, 20, 120, 720];
/** Jitter of the delay: +-20 percent, so many failures do not retry in the same second. */
const JITTER = 0.2;
const BATCH = 50;

/** Delay before retry number `retry` (1-based), without jitter. */
export function backoffSeconds(retry: number, baseSeconds: number): number {
  return baseSeconds * FACTORS[Math.min(retry, FACTORS.length) - 1]!;
}

export interface DeliveryHooks {
  /** The message of a row, rebuilt from its references; `null` when the target is gone. */
  render(row: DeliveryRow): Message | null;
  /** `false` when the receiver may no longer get the message: the row is dropped, not sent. */
  allowed?(row: DeliveryRow): boolean;
  deferUntil?(row: DeliveryRow, now: number): number | undefined;
  /** Sends over one channel; throws `SendError` with a fixed code. */
  send(channel: DeliveryChannel, message: Message, row: DeliveryRow): Promise<void>;
}

export interface DeliveryOptions {
  now?: () => number;
  random?: () => number;
  log: ErrLog;
}

export interface Refs {
  card_id?: string | null;
  run_id?: string | null;
  approval_id?: string | null;
  alert_code?: string | null;
  user_id?: string | null;
}

export function createDeliveryQueue(
  ctx: AppContext,
  hooks: DeliveryHooks,
  options: DeliveryOptions,
) {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const repo = ctx.repos.notificationDeliveries;
  const { notifyMaxAttempts: maxRetries, notifyRetryBaseSeconds: base } = ctx.config;
  const inFlight = new Set<string>();
  const iso = (ms: number = now()) => new Date(ms).toISOString();

  /** Stores one row per channel; they are sent by the next `processDue`. */
  function enqueue(
    kind: DeliveryEventKind,
    channels: DeliveryChannel[],
    refs: Refs,
  ): DeliveryRow[] {
    return channels.map((channel) =>
      repo.create({ channel, event_kind: kind, next_attempt_at: iso(), ...refs }),
    );
  }

  function fail(row: DeliveryRow, code: ErrorCode): void {
    const attempts = row.attempts + 1;
    const stamp = iso();
    if (!isTransient(code)) {
      repo.settle(
        row.id,
        { status: 'failed', attempts, next_attempt_at: null, last_error_code: code },
        stamp,
      );
      return;
    }
    if (attempts > maxRetries) {
      const settled = repo.settle(
        row.id,
        { status: 'dead', attempts, next_attempt_at: null, last_error_code: code },
        stamp,
      );
      // Ids, channel and fixed codes only: no content and no address.
      if (settled) {
        ctx.repos.auditLog.create({
          actor: 'system',
          action: 'notification.dead',
          target: row.id,
          details: { channel: row.channel, event_kind: row.event_kind, code, attempts },
        });
      }
      return;
    }
    const seconds = backoffSeconds(attempts, base) * (1 - JITTER + random() * 2 * JITTER);
    repo.settle(
      row.id,
      {
        status: 'pending',
        attempts,
        next_attempt_at: iso(now() + Math.round(seconds * 1000)),
        last_error_code: code,
      },
      stamp,
    );
  }

  async function attempt(row: DeliveryRow): Promise<void> {
    if (hooks.allowed?.(row) === false) return repo.delete(row.id);
    const defer = hooks.deferUntil?.(row, now());
    if (defer !== undefined) {
      repo.settle(
        row.id,
        {
          status: 'pending',
          attempts: row.attempts,
          next_attempt_at: iso(defer),
          last_error_code: row.last_error_code,
        },
        iso(),
      );
      return;
    }
    const message = hooks.render(row);
    if (!message) return fail(row, 'target_gone');
    try {
      await hooks.send(row.channel, message, row);
    } catch (error) {
      const code = error instanceof SendError ? error.code : 'internal';
      options.log(`Benachrichtigung über ${row.channel} nicht zugestellt (${code}).`);
      return fail(row, code);
    }
    repo.settle(
      row.id,
      {
        status: 'sent',
        attempts: row.attempts + 1,
        next_attempt_at: null,
        last_error_code: null,
      },
      iso(),
    );
  }

  /** Sends everything that is due. Safe to call often and from several places. */
  async function processDue(): Promise<number> {
    const rows = repo.due(iso(), BATCH).filter((row) => !inFlight.has(row.id));
    for (const row of rows) inFlight.add(row.id);
    await Promise.all(
      rows.map((row) =>
        attempt(row)
          .catch((error: unknown) => {
            options.log('Zustellung fehlgeschlagen', error);
            fail(row, 'internal');
          })
          .finally(() => inFlight.delete(row.id)),
      ),
    );
    return rows.length;
  }

  /** Owner action: a failed or dead row goes back to the queue with a fresh count. */
  function retry(id: string): boolean {
    return repo.requeue(id, iso());
  }

  return { enqueue, processDue, retry };
}

export type DeliveryQueue = ReturnType<typeof createDeliveryQueue>;
