/**
 * The "at once" half of the sync, next to the schedule of `engine.ts` (which stays as the safety net).
 *
 * - **Watcher:** every `RUNLANE_SYNC_PROBE_SECONDS` each source whose connector has `probe` is asked for its
 *   state. A new state runs board discovery and the links of the source; if the answer names the states of the
 *   boards, only the links of changed boards, and nothing at all for the connector's own writes. Sources and links
 *   in state `error` stay watched (unless a person has to act) and run again once the source answers. What cannot start now (the link is
 *   running, the parallel limit is reached, the host asked to wait) stays wanted until it has started. A failing
 *   probe only backs off; it never changes the state of a source or link.
 * - **Way back:** a local change of a linked card in a `two_way` link runs that link after a short quiet time, and
 *   only if the link really has something to send. Changes by the sync itself (`sync:*`) are ignored.
 *
 * All of this lives in memory: after a restart the first round runs every watched source once, and links with
 * unsent local changes run again.
 */
import type { SyncLinkRow, SyncSourceRow } from '@runlane/db';
import { backoffMs } from '@runlane/providers';
import type { ServerEvent } from '@runlane/shared';
import {
  isSyncError,
  PROBE_STATE_MAX,
  probeStateSchema,
  SyncError,
  type Connector,
  type ConnectorContext,
  type ProbeState,
} from '@runlane/sync-sdk';
import type { AppContext } from '../../context.ts';
import { isSyncActor } from '../actor.ts';
import type { SyncEngine } from './engine.ts';
import { planItem, unsentHashes, type PlanEnv, type UnsentReason } from './push.ts';
import type { Target } from './mapping.ts';
import { lookedAfter } from './recovery.ts';
import type { ResolveConnector, RunOutcome } from './types.ts';
import { appConnectionOf, sourceCredentials } from '../credentials.ts';

const PROBE_TIMEOUT_MS = 30_000;
/** Longest pause between probes of a failing source (a longer `retryAfterMs` of the host still counts). */
const MAX_PROBE_BACKOFF_MS = 10 * 60_000;
/** A local change waits this long for the next one before the link runs ... */
const QUIET_MS = 2000;
/** ... but never longer than this while changes keep coming. */
const MAX_QUIET_MS = 10_000;
/** How soon a run that found its link busy or the limit reached is tried again. */
const RETRY_MS = 500;
/** Reading a secret writes an audit entry: the watcher does it once per connection and hour, not every round. */
const CREDENTIALS_TTL_MS = 60 * 60_000;

/** Runs `task` after `ms`; returns the cancel function. */
export type Schedule = (task: () => void, ms: number) => () => void;

const realSchedule: Schedule = (task, ms) => {
  const timer = setTimeout(task, ms);
  timer.unref();
  return () => clearTimeout(timer);
};

export interface LiveDeps {
  engine: Pick<SyncEngine, 'runLink' | 'runDiscovery' | 'canStart'>;
  resolveConnector: ResolveConnector;
  /** Context for connector calls; default: from the server context. */
  contextFor?: (source: SyncSourceRow, signal: AbortSignal) => ConnectorContext;
  /** Seconds between probes of a source; 0 = no watcher (the way back stays). */
  probeSeconds: number;
  now?: () => Date;
  random?: () => number;
  schedule?: Schedule;
  log?: (message: string, error?: unknown) => void;
}

interface Watched {
  state: string | null;
  boards: Record<string, string>;
  failures: number;
  nextAt: number;
  probing: boolean;
  /** Links already taken note of; a new or resumed one runs once. */
  links: Set<string>;
  discovery: boolean;
  pending: Set<string>;
}

interface Outbound {
  /** Changed cards; `null` = any card of the link. */
  cards: Set<string> | null;
  since: number;
  cancel: () => void;
}

interface CardEventData {
  card?: { id?: unknown };
  card_id?: unknown;
  link_id?: unknown;
  actor?: unknown;
}

const CARD_EVENTS = new Set(['card.updated', 'card.moved', 'card.commented', 'card.bulk_changed']);

/** The answer of `probe` in one shape; `null` if the connector cannot tell. */
function probeAnswer(value: unknown): ProbeState | null {
  if (value === null) return null;
  if (typeof value === 'string' && value.length <= PROBE_STATE_MAX) return { revision: value };
  const parsed = probeStateSchema.safeParse(value);
  if (!parsed.success) throw new SyncError('permanent', 'The connector returned an invalid state.');
  return parsed.data;
}

export class LiveSync {
  readonly #ctx: AppContext;
  readonly #deps: LiveDeps;
  readonly #sources = new Map<string, Watched>();
  readonly #outbound = new Map<string, Outbound>();
  readonly #tasks = new Set<Promise<unknown>>();
  readonly #credentials = new Map<string, { token: string; stamp: string; until: number }>();
  readonly #abort = new AbortController();
  #unsubscribe: (() => void) | undefined;
  #cancelRound: (() => void) | undefined;
  #cancelPump: (() => void) | undefined;
  #stopped = false;

  constructor(ctx: AppContext, deps: LiveDeps) {
    this.#ctx = ctx;
    this.#deps = deps;
  }

  get #nowMs(): number {
    return (this.#deps.now?.() ?? new Date()).getTime();
  }

  get #schedule(): Schedule {
    return this.#deps.schedule ?? realSchedule;
  }

  start(): void {
    this.#unsubscribe = this.#ctx.events.subscribe({
      close: () => {},
      send: (event) => {
        // A throw here would break the publisher.
        try {
          this.#onEvent(event);
        } catch (error) {
          this.#deps.log?.('Sync could not take note of a card change', error);
        }
      },
    });
    // What was changed locally but not sent before a restart.
    for (const link of this.#ctx.repos.syncLinks.list()) {
      if (link.direction === 'two_way' && link.status === 'active') this.#mark(link.id, null);
    }
    if (this.#deps.probeSeconds > 0) this.#arm(0);
  }

  /** Stops timers and the subscription and waits for what is running. */
  async stop(): Promise<void> {
    this.#stopped = true;
    this.#unsubscribe?.();
    this.#cancelRound?.();
    this.#cancelPump?.();
    for (const entry of this.#outbound.values()) entry.cancel();
    this.#outbound.clear();
    this.#abort.abort();
    await this.idle();
    this.#credentials.clear();
  }

  /** Resolves when all probes and runs started here are finished. */
  async idle(): Promise<void> {
    while (this.#tasks.size > 0) await Promise.allSettled([...this.#tasks]);
  }

  #track(work: Promise<unknown>): void {
    const task = work
      .catch((error: unknown) => this.#deps.log?.('Immediate sync failed unexpectedly', error))
      .finally(() => this.#tasks.delete(task));
    this.#tasks.add(task);
  }

  // --- watcher ---------------------------------------------------------------------------------------------

  #arm(ms: number): void {
    this.#cancelRound = this.#schedule(() => {
      this.#round();
      if (!this.#stopped) this.#arm(this.#deps.probeSeconds * 1000);
    }, ms);
  }

  #round(): void {
    const sources = this.#ctx.repos.syncSources.list().filter(lookedAfter);
    const active = new Set(sources.map((s) => s.id));
    // A paused or removed source starts afresh when it comes back.
    for (const id of this.#sources.keys()) if (!active.has(id)) this.#sources.delete(id);
    for (const source of sources) {
      let watched = this.#sources.get(source.id);
      if (!watched) {
        watched = {
          state: null,
          boards: {},
          failures: 0,
          nextAt: 0,
          probing: false,
          links: new Set(),
          discovery: false,
          pending: new Set(),
        };
        this.#sources.set(source.id, watched);
      }
      if (watched.state !== null) this.#noteLinks(source.id, watched);
      if (watched.probing || watched.nextAt > this.#nowMs) continue;
      watched.probing = true;
      this.#track(this.#probe(source, watched));
    }
    this.#pump();
  }

  #activeLinks(sourceId: string): SyncLinkRow[] {
    return this.#ctx.repos.syncLinks
      .list()
      .filter((link) => link.source_id === sourceId && lookedAfter(link));
  }

  #noteLinks(sourceId: string, watched: Watched): void {
    const links = this.#activeLinks(sourceId).map((link) => link.id);
    for (const id of links) if (!watched.links.has(id)) watched.pending.add(id);
    watched.links = new Set(links);
  }

  async #probe(source: SyncSourceRow, watched: Watched): Promise<void> {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.#abort.signal]);
    const cancel = this.#schedule(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      const factory = this.#deps.resolveConnector(source.connector);
      if (!factory) return;
      const connector = await factory.create(source.config);
      if (!connector.probe) return;
      const answer = probeAnswer(await connector.probe(this.#context(source, signal)));
      const recovered = watched.failures > 0;
      watched.failures = 0;
      watched.nextAt = 0;
      if (this.#stopped || !answer) return;
      // Back after failures: whatever gave up in the meantime gets another try.
      if (recovered) this.#wantFailed(source.id, watched);
      if (answer.revision !== watched.state) this.#take(source.id, watched, answer);
      this.#pump();
    } catch (error) {
      if (this.#stopped) return;
      watched.failures += 1;
      const kind = isSyncError(error) ? error.kind : 'transient';
      if (kind === 'unauthorized' && source.connection_id)
        this.#credentials.delete(source.connection_id);
      const backoff = Math.min(
        MAX_PROBE_BACKOFF_MS,
        backoffMs(watched.failures - 1, this.#deps.probeSeconds * 1000, this.#deps.random),
      );
      const asked = isSyncError(error) ? (error.retryAfterMs ?? 0) : 0;
      watched.nextAt = this.#nowMs + Math.max(backoff, asked);
      // Only the class: the message may name the repository.
      if (watched.failures === 1) this.#deps.log?.(`Sync probe failed (${kind})`);
    } finally {
      cancel();
      watched.probing = false;
    }
  }

  #wantFailed(sourceId: string, watched: Watched): void {
    if (this.#ctx.repos.syncSources.get(sourceId)?.status === 'error') watched.discovery = true;
    for (const link of this.#activeLinks(sourceId))
      if (link.status === 'error') watched.pending.add(link.id);
  }

  /**
   * Takes over a new state: what has to run is wanted before the state counts as seen; a run that is under way may
   * have read the old one, so it is run again afterwards. The first answer counts as a change of everything.
   */
  #take(sourceId: string, watched: Watched, answer: ProbeState): void {
    const links = this.#activeLinks(sourceId);
    const boardOf = (link: SyncLinkRow) =>
      this.#ctx.repos.syncBoards.get(link.board_id)?.external_board_id ?? '';
    const now = answer.boards ?? {};
    const changed = new Set(
      [...Object.keys(watched.boards), ...Object.keys(now)].filter(
        (id) => watched.boards[id] !== now[id],
      ),
    );
    const first = watched.state === null;
    // Only our own writes: nothing to read. A board with several links is read by all of them.
    const own =
      !first &&
      changed.size > 0 &&
      [...changed].every(
        (id) =>
          (answer.own?.[id] ?? []).includes(watched.boards[id] ?? '') &&
          links.filter((link) => boardOf(link) === id).length <= 1,
      );
    if (!own) watched.discovery = true;
    for (const link of links) {
      const wanted = first || !answer.boards || (!own && changed.has(boardOf(link)));
      if (wanted || !watched.links.has(link.id)) watched.pending.add(link.id);
    }
    watched.links = new Set(links.map((link) => link.id));
    watched.boards = now;
    watched.state = answer.revision;
  }

  #context(source: SyncSourceRow, signal: AbortSignal): ConnectorContext {
    if (this.#deps.contextFor) return this.#deps.contextFor(source, signal);
    const note = (message: string) => this.#deps.log?.(message);
    return {
      fetch: this.#ctx.fetcher,
      credentials: this.#credentialsOf(source),
      logger: { debug: () => {}, info: () => {}, warn: note, error: note },
      now: () => new Date(this.#nowMs),
      signal,
    };
  }

  #credentialsOf(source: SyncSourceRow): Record<string, unknown> {
    if (!source.connection_id) return {};
    // A GitHub App hands out tokens per repository itself; nothing to keep here.
    if (appConnectionOf(this.#ctx, source))
      return sourceCredentials(this.#ctx, source, 'sync.probe', () => this.#nowMs);
    return { token: this.#token(source.connection_id) };
  }

  #token(connectionId: string): string {
    const stamp = this.#ctx.repos.connections.get(connectionId)?.updated_at;
    const cached = this.#credentials.get(connectionId);
    if (cached && cached.stamp === stamp && cached.until > this.#nowMs) return cached.token;
    this.#credentials.delete(connectionId);
    try {
      const token = this.#ctx.connections.getSecret(connectionId, {
        actor: 'system',
        purpose: 'sync.probe',
      });
      if (stamp)
        this.#credentials.set(connectionId, {
          token,
          stamp,
          until: this.#nowMs + CREDENTIALS_TTL_MS,
        });
      return token;
    } catch {
      throw new SyncError('unauthorized', 'The connection of the source has no usable secret.');
    }
  }

  /** Starts what is wanted and can start now; the rest is tried again. */
  #pump(): void {
    if (this.#stopped) return;
    this.#cancelPump?.();
    this.#cancelPump = undefined;
    let waitMs: number | null = null;
    const later = (ms: number) => (waitMs = waitMs === null ? ms : Math.min(waitMs, ms));
    for (const [sourceId, watched] of this.#sources) {
      if (watched.discovery) {
        if (this.#deps.engine.canStart(`source:${sourceId}`)) {
          watched.discovery = false;
          this.#track(
            this.#deps.engine.runDiscovery(sourceId).then((outcome) => {
              if (outcome.status === 'busy') watched.discovery = true;
              // Discovery may have connected new boards: they run now, not at the next round.
              else if (!this.#stopped) this.#noteLinks(sourceId, watched);
              this.#after(outcome);
            }),
          );
        } else later(RETRY_MS);
      }
      for (const linkId of watched.pending) {
        const hold = this.#hostWait(linkId);
        if (hold > 0) later(hold);
        else if (!this.#deps.engine.canStart(`link:${linkId}`)) later(RETRY_MS);
        else {
          watched.pending.delete(linkId);
          this.#track(
            this.#deps.engine.runLink(linkId).then((outcome) => {
              if (outcome.status === 'busy') watched.pending.add(linkId);
              this.#after(outcome);
            }),
          );
        }
      }
    }
    if (waitMs !== null) this.#cancelPump = this.#schedule(() => this.#pump(), waitMs);
  }

  /** A finished run frees a place; a busy one is retried after a pause, not in a loop. */
  #after(outcome: RunOutcome): void {
    if (this.#stopped) return;
    if (outcome.status !== 'busy') this.#pump();
    else this.#cancelPump ??= this.#schedule(() => this.#pump(), RETRY_MS);
  }

  /** How long the host of this link asked to be left alone. */
  #hostWait(linkId: string): number {
    const link = this.#ctx.repos.syncLinks.get(linkId);
    if (link?.last_error_code !== 'rate_limited' || !link.next_run_at) return 0;
    return Math.max(0, Date.parse(link.next_run_at) - this.#nowMs);
  }

  // --- way back --------------------------------------------------------------------------------------------

  /** A person changed what the link may send: all its cards are looked at, after the usual quiet time. */
  linkChanged(linkId: string): void {
    // Not running (tests drive the engine themselves): nothing is scheduled.
    if (this.#unsubscribe) this.#changed(linkId, null);
  }

  #onEvent(event: ServerEvent): void {
    if (!CARD_EVENTS.has(event.type)) return;
    const data = (event.data ?? {}) as CardEventData;
    if (typeof data.actor === 'string' && isSyncActor(data.actor)) return;
    if (event.type === 'card.bulk_changed') {
      // With a link id it is the bundle of a pull, so the sync's own writing.
      if (data.link_id !== undefined || !event.project_id) return;
      for (const link of this.#ctx.repos.syncLinks.list()) {
        if (link.project_id === event.project_id) this.#changed(link.id, null);
      }
      return;
    }
    const cardId = data.card?.id ?? data.card_id;
    if (typeof cardId !== 'string') return;
    for (const item of this.#ctx.repos.syncItems.listByCard(cardId)) {
      this.#changed(item.link_id, cardId);
    }
  }

  #changed(linkId: string, cardId: string | null): void {
    const link = this.#ctx.repos.syncLinks.get(linkId);
    if (link?.direction !== 'two_way' || link.status !== 'active') return;
    this.#mark(linkId, cardId === null ? null : [cardId]);
  }

  /** Notes changed cards of a link and (re)starts its quiet time, or waits `delayMs`. */
  #mark(linkId: string, cards: Iterable<string> | null, delayMs?: number): void {
    if (this.#stopped) return;
    const entry = this.#outbound.get(linkId);
    entry?.cancel();
    const known = entry ? entry.cards : new Set<string>();
    const merged = cards === null || known === null ? null : new Set([...known, ...cards]);
    const since = entry?.since ?? this.#nowMs;
    const wait = delayMs ?? Math.max(0, Math.min(QUIET_MS, since + MAX_QUIET_MS - this.#nowMs));
    this.#outbound.set(linkId, {
      cards: merged,
      since,
      cancel: this.#schedule(() => this.#track(this.#send(linkId)), wait),
    });
  }

  async #send(linkId: string): Promise<void> {
    const entry = this.#outbound.get(linkId);
    if (!entry || this.#stopped) return;
    const hold = this.#hostWait(linkId);
    if (hold > 0 || !this.#deps.engine.canStart(`link:${linkId}`)) {
      this.#mark(linkId, [], hold || RETRY_MS);
      return;
    }
    // Taken out before looking: a change that arrives from here on makes a new entry and is not lost.
    this.#outbound.delete(linkId);
    const wait = await this.#unsent(linkId, entry.cards);
    if (wait === null) return;
    if (wait > 0 || !this.#deps.engine.canStart(`link:${linkId}`)) {
      this.#mark(linkId, entry.cards, wait || RETRY_MS);
      return;
    }
    const outcome = await this.#deps.engine.runLink(linkId);
    if (outcome.status === 'busy') this.#mark(linkId, entry.cards, RETRY_MS);
  }

  /**
   * Whether the link has something to send for these cards: `null` = nothing, `0` = now, else milliseconds until
   * a failed change may be sent again. A card event without a change for the source (the common case) costs no run.
   */
  async #unsent(linkId: string, cards: Set<string> | null): Promise<number | null> {
    const { repos } = this.#ctx;
    const link = repos.syncLinks.get(linkId);
    const source = link && repos.syncSources.get(link.source_id);
    if (!link || !source || link.direction !== 'two_way') return null;
    if (link.status !== 'active' || source.status === 'paused') return null;
    let connector: Connector | undefined;
    try {
      connector = await this.#deps.resolveConnector(source.connector)?.create(source.config);
    } catch {
      return null; // The next scheduled run reports a broken configuration.
    }
    const capabilities = new Set(connector?.describe().capabilities);
    if (!capabilities.has('push')) return null;

    const items = repos.syncItems
      .listByLink(linkId)
      .filter((item) => item.card_id && (cards === null || cards.has(item.card_id)));
    const env: PlanEnv = {
      columns: repos.columns.listByProject(link.project_id),
      canDelete: capabilities.has('delete'),
      statusMemo: new Map(),
    };
    let wait: number | null = null;
    for (const item of items) {
      const card = repos.cards.get(item.card_id!);
      if (!card) continue;
      const refused = new Map<Target, UnsentReason>();
      const planned = planItem(env, link, item, card, {}, undefined, undefined, refused);
      // What the source cannot take (or can take again) is shown at the card: the run writes that down.
      if (unsentHashes(item, card, refused)) return 0;
      if (!planned) continue;
      const row = repos.syncOutbox.findByItem(item.id);
      // Refused or given up: the same change is not sent again.
      const same = row?.idempotency_key === planned.change.idempotencyKey;
      if (same && row.state !== 'pending') continue;
      const due = same && row.next_attempt_at ? Date.parse(row.next_attempt_at) - this.#nowMs : 0;
      if (due <= 0) return 0;
      wait = wait === null ? due : Math.min(wait, due);
    }
    if (capabilities.has('comments')) {
      const byId = new Map(items.map((item) => [item.id, item]));
      for (const comment of repos.syncItems.listUserComments(linkId)) {
        const item = byId.get(comment.item_id);
        if (item && item.base_hashes[`lc:${comment.comment_id}`] === undefined) return 0;
      }
    }
    return wait;
  }
}
