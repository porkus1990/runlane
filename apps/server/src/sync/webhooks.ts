/**
 * Generic webhook entry of the sync (SY-5). A system that has changed tells Runlane "look again":
 * the only effect of a genuine delivery is one pull of that link. Nothing from the body is ever applied to a card
 * (the connector's `verifyWebhook` only decides whether the delivery is genuine).
 *
 * Model follows the GitHub entry of the PR sync (HA-3, `git/service.ts`): the secret lives in the vault, unauthenticated
 * callers must not fill the audit log or the caches, repeated delivery ids are dropped, and a burst is merged into one run.
 * Every reason to refuse (unknown link, no `webhook` capability, not enabled, paused, bad signature) ends in the same
 * `notFound()`, so a caller learns nothing about which links exist.
 */
import { randomBytes } from 'node:crypto';
import type { Connector, ConnectorContext, WebhookRequest } from '@runlane/sync-sdk';
import type { AppContext } from '../context.ts';
import { notFound } from '../errors.ts';
import { connectorResolverOf } from './engine/resolver.ts';
import type { ResolveConnector } from './engine/types.ts';

/** Connection type that holds the secret of one link in the vault (`config.link_id` names the link). */
export const WEBHOOK_CONNECTION_TYPE = 'sync_webhook';
/** Replay cache per link: delivery ids stay for 24 hours, at most 1000 per link. */
export const DELIVERY_TTL_MS = 24 * 60 * 60_000;
export const DELIVERY_MAX = 1000;
/** At most one webhook-triggered run per link in this window; the rest is merged into one run at its end. */
export const THROTTLE_MS = 10_000;
/** Time the connector gets to check a signature. */
const VERIFY_TIMEOUT_MS = 10_000;
/** From this many refused signatures within 24 hours the diagnostics show a notice. */
export const REJECTED_NOTICE_THRESHOLD = 20;
/** Memory bound for the list of refusals; far above the threshold. */
const REJECTED_KEEP = 1000;
const DAY_MS = 24 * 60 * 60_000;

export const WEBHOOK_RESULTS = [
  'accepted',
  'replay',
  'throttled',
  'rejected',
  'not_found',
] as const;
export type WebhookResult = (typeof WEBHOOK_RESULTS)[number];

interface Counters {
  results: Map<WebhookResult, number>;
  /** Times of refused signatures of enabled links (newest last), for the diagnostics notice. */
  rejected: number[];
}
const counters = new WeakMap<AppContext, Counters>();

function countersOf(ctx: AppContext): Counters {
  let value = counters.get(ctx);
  if (!value) counters.set(ctx, (value = { results: new Map(), rejected: [] }));
  return value;
}

function record(ctx: AppContext, result: WebhookResult, nowMs: number): void {
  const state = countersOf(ctx);
  state.results.set(result, (state.results.get(result) ?? 0) + 1);
  if (result !== 'rejected') return;
  state.rejected.push(nowMs);
  // Oldest entries beyond the bound carry no information the threshold needs.
  if (state.rejected.length > REJECTED_KEEP)
    state.rejected.splice(0, state.rejected.length - REJECTED_KEEP);
}

/** Prometheus text of `runlane_sync_webhooks_total{result}`; all labels are fixed, no link appears. */
export function renderWebhookMetrics(ctx: AppContext): string {
  const { results } = countersOf(ctx);
  return [
    '# TYPE runlane_sync_webhooks_total counter',
    ...WEBHOOK_RESULTS.map(
      (result) => `runlane_sync_webhooks_total{result="${result}"} ${results.get(result) ?? 0}`,
    ),
    '',
  ].join('\n');
}

/** For the diagnostics notice `sync_webhook_rejected`: many refused signatures in 24 hours. */
export function webhookRejectedFlag(ctx: AppContext, nowMs = Date.now()): boolean {
  return (
    countersOf(ctx).rejected.filter((at) => nowMs - at <= DAY_MS).length >=
    REJECTED_NOTICE_THRESHOLD
  );
}

export interface WebhookDeps {
  /** Starts a pull of the link now (the engine's `runLink`); must not throw. */
  trigger: (linkId: string) => void;
  resolveConnector?: ResolveConnector;
  now?: () => number;
  throttleMs?: number;
  log?: (message: string, error?: unknown) => void;
}

interface Throttle {
  last: number;
  timer?: NodeJS.Timeout;
}

export class SyncWebhooks {
  readonly #ctx: AppContext;
  readonly #deps: WebhookDeps;
  /** Secrets read from the vault once per change, so that unauthenticated requests do not write audit entries. */
  readonly #secrets = new Map<string, { connection: string; updated_at: string; secret: string }>();
  /**
   * Replay protection: delivery ids already seen, per link, oldest first. In memory is enough: a restart only reopens
   * the window for a replay of a still valid signature, which at worst triggers one extra pull (the state is always
   * fetched again, never taken from the body). Bounded by age and count; only genuine deliveries are remembered, so
   * nobody can fill it without the secret.
   */
  readonly #deliveries = new Map<string, Map<string, number>>();
  readonly #throttle = new Map<string, Throttle>();

  constructor(ctx: AppContext, deps: WebhookDeps) {
    this.#ctx = ctx;
    this.#deps = deps;
  }

  get #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }

  get #throttleMs(): number {
    return this.#deps.throttleMs ?? THROTTLE_MS;
  }

  #connectionOf(linkId: string) {
    const { repos } = this.#ctx;
    return repos.connections
      .listByType(WEBHOOK_CONNECTION_TYPE)
      .find((connection) => connection.config['link_id'] === linkId);
  }

  /** Creates or renews the secret of a link; the caller shows it exactly once. */
  createSecret(linkId: string, actor: string): { secret: string } {
    const secret = `rlh_${randomBytes(32).toString('base64url')}`;
    this.#ctx.redactor.addSecret(secret);
    const existing = this.#connectionOf(linkId);
    if (existing) this.#ctx.connections.update(existing.id, { secret }, actor);
    else {
      this.#ctx.connections.create(
        {
          type: WEBHOOK_CONNECTION_TYPE,
          name: 'Sync-Webhook',
          config: { link_id: linkId },
          secret,
        },
        actor,
      );
    }
    this.#secrets.delete(linkId);
    this.#deliveries.delete(linkId);
    return { secret };
  }

  /** Disables the webhook of a link. Returns whether there was one. */
  removeSecret(linkId: string, actor: string): boolean {
    const existing = this.#connectionOf(linkId);
    this.#secrets.delete(linkId);
    this.#deliveries.delete(linkId);
    if (!existing) return false;
    this.#ctx.connections.delete(existing.id, actor);
    return true;
  }

  /** Whether the connector of the source can verify webhooks at all (capability `webhook`). */
  async supports(connectorName: string, config: unknown): Promise<boolean> {
    const connector = await this.#connector(connectorName, config);
    return !!connector?.verifyWebhook && connector.describe().capabilities.includes('webhook');
  }

  /** Whether the link has a webhook secret (that is what "enabled" means). */
  isEnabled(linkId: string): boolean {
    return this.#connectionOf(linkId) !== undefined;
  }

  #secretOf(linkId: string): string | null {
    const connection = this.#connectionOf(linkId);
    if (!connection) return null;
    const cached = this.#secrets.get(linkId);
    if (cached?.connection === connection.id && cached.updated_at === connection.updated_at) {
      return cached.secret;
    }
    try {
      const secret = this.#ctx.connections.getSecret(connection.id, {
        actor: 'system',
        purpose: 'sync.webhook.verify',
      });
      this.#secrets.set(linkId, {
        connection: connection.id,
        updated_at: connection.updated_at,
        secret,
      });
      return secret;
    } catch {
      return null;
    }
  }

  /**
   * Handles one delivery. Resolves with what happened to a genuine delivery; every refusal throws the same 404.
   * A genuine delivery that is a replay or merged into a pending run is still answered like a normal one.
   */
  async receive(
    linkId: string,
    request: WebhookRequest,
  ): Promise<'accepted' | 'replay' | 'throttled'> {
    const { repos } = this.#ctx;
    const refuse = (result: WebhookResult): never => {
      record(this.#ctx, result, this.#now);
      throw notFound();
    };
    const link = repos.syncLinks.get(linkId);
    const source = link && repos.syncSources.get(link.source_id);
    const board = link && repos.syncBoards.get(link.board_id);
    if (!link || !source || !board || link.status === 'paused' || source.status === 'paused') {
      return refuse('not_found');
    }
    const connector = await this.#connector(source.connector, source.config);
    if (!connector?.verifyWebhook || !connector.describe().capabilities.includes('webhook')) {
      return refuse('not_found');
    }
    const secret = this.#secretOf(link.id);
    if (!secret) return refuse('not_found');

    let verdict;
    try {
      verdict = await connector.verifyWebhook({ ...request, secret }, this.#connectorContext());
    } catch (error) {
      this.#deps.log?.('Sync webhook check failed', error);
      return refuse('rejected');
    }
    if (!verdict.valid) return refuse('rejected');

    if (verdict.deliveryId && this.#seenDelivery(link.id, verdict.deliveryId)) {
      record(this.#ctx, 'replay', this.#now);
      return 'replay';
    }
    // The payload may name the boards that changed; if this link's board is not among them there is nothing to look at.
    if (verdict.boardIds && !verdict.boardIds.includes(board.external_board_id)) {
      record(this.#ctx, 'accepted', this.#now);
      return 'accepted';
    }
    const merged = this.#schedule(link.id);
    record(this.#ctx, merged ? 'throttled' : 'accepted', this.#now);
    return merged ? 'throttled' : 'accepted';
  }

  async #connector(name: string, config: unknown): Promise<Connector | undefined> {
    const resolve = this.#deps.resolveConnector ?? connectorResolverOf(this.#ctx);
    try {
      return await resolve(name)?.create(config);
    } catch {
      return undefined;
    }
  }

  /** Verification needs no credentials and no network: an empty credential set and a short deadline. */
  #connectorContext(): ConnectorContext {
    const note = () => {};
    return {
      fetch: this.#ctx.fetcher,
      credentials: {},
      logger: { debug: note, info: note, warn: note, error: note },
      now: () => new Date(this.#now),
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    };
  }

  /** `true` if this delivery id was already handled (systems resend on request and on timeout). */
  #seenDelivery(linkId: string, delivery: string): boolean {
    let seen = this.#deliveries.get(linkId);
    if (!seen) this.#deliveries.set(linkId, (seen = new Map()));
    const now = this.#now;
    for (const [key, at] of seen) {
      if (now - at <= DELIVERY_TTL_MS && seen.size < DELIVERY_MAX) break;
      seen.delete(key);
    }
    if (seen.has(delivery)) return true;
    seen.set(delivery, now);
    return false;
  }

  /**
   * The first delivery in a window starts a pull at once; the rest of the window is merged into one pull when the
   * window ends. Returns `true` if the delivery was merged.
   */
  #schedule(linkId: string): boolean {
    let state = this.#throttle.get(linkId);
    if (!state) this.#throttle.set(linkId, (state = { last: -Infinity }));
    const now = this.#now;
    if (!state.timer && now - state.last >= this.#throttleMs) {
      state.last = now;
      this.#deps.trigger(linkId);
      return false;
    }
    if (!state.timer) {
      const held = state;
      held.timer = setTimeout(
        () => {
          held.timer = undefined;
          held.last = this.#now;
          this.#deps.trigger(linkId);
        },
        Math.max(0, held.last + this.#throttleMs - now),
      );
      held.timer.unref();
    }
    return true;
  }

  /** Stops held-back pulls (shutdown). */
  close(): void {
    for (const state of this.#throttle.values()) clearTimeout(state.timer);
    this.#throttle.clear();
  }
}
