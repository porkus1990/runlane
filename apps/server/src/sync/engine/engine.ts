/**
 * The sync engine (SY-3a): runs pulls and board discovery as jobs with a lease. At most one run per link (and per
 * source for discovery), `RUNLANE_SYNC_MAX_PARALLEL` runs overall, restart-safe (`recover`), error classes decide
 * retry or failure. Cards are written in `pull.ts` (pull) and `conflicts.ts` (settling a conflict); `push.ts` sends
 * local changes (SY-3b), `preview.ts` is the dry run.
 */
import { backoffMs } from '@runlane/providers';
import type { SyncLinkRow, SyncSourceRow } from '@runlane/db';
import { scheduleSchema } from '@runlane/shared';
import {
  isSyncError,
  SyncError,
  type Connector,
  type ConnectorContext,
  type SyncErrorKind,
} from '@runlane/sync-sdk';
import type { AppContext } from '../../context.ts';
import { nextRun, type CronSchedule } from '../../schedule/cron.ts';
import { AppError } from '../../errors.ts';
import { readConflictValues, resolveConflictNow, type ConflictValues } from './conflicts.ts';
import { discoverBoards } from './discover.ts';
import {
  openHints,
  readHintValues,
  resolveHintsNow,
  type CardHints,
  type HintGroup,
} from './hints.ts';
import { previewLinkNow } from './preview.ts';
import { pullLink } from './pull.ts';
import { pushLink, type PushCounts } from './push.ts';
import { errorWaitMs, lookedAfter, retriesByItself } from './recovery.ts';
import { recordRun } from './stats.ts';
import type { SyncPreview } from '../api-ports.ts';
import type { EngineDeps, RunOptions, RunOutcome } from './types.ts';
import { sourceCredentials } from '../credentials.ts';
import { revision } from '../../flows/http.ts';
import { hashValue } from './mapping.ts';

export const SYNC_JOB = 'sync.run';
const DEFAULT_LEASE_MS = 2 * 60_000;
const DEFAULT_RUN_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_BACKOFF_BASE_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60_000;
/** After this many consecutive transient failures a link or source is reported as failing. */
const TRANSIENT_LIMIT = 10;
const DUE_BATCH = 100;

interface Failure {
  kind: SyncErrorKind;
  retryAfterMs: number;
}

/** The link was paused while its push phase was running. */
class LinkPaused extends Error {}
export class SyncEngine {
  readonly #ctx: AppContext;
  readonly #deps: EngineDeps;
  readonly #active = new Set<string>();
  readonly #tasks = new Set<Promise<unknown>>();
  /** Discoveries under way, by source: a link whose board is missing waits for them. */
  readonly #discoveries = new Map<string, Promise<unknown>>();
  #timer: NodeJS.Timeout | undefined;

  constructor(ctx: AppContext, deps: EngineDeps) {
    this.#ctx = ctx;
    this.#deps = deps;
  }

  get #now(): Date {
    return this.#deps.now?.() ?? new Date();
  }

  get #maxParallel(): number {
    return this.#deps.maxParallel ?? this.#ctx.config.syncMaxParallel;
  }

  /**
   * After a restart: runs that were open are closed as failed and their job rows removed (the one instance that
   * held a lease is gone). Due times live in the links and sources, so nothing is lost.
   */
  recover(): number {
    const { repos } = this.#ctx;
    const closed = repos.syncRuns.failRunning('interrupted', this.#now.toISOString());
    for (const job of repos.jobs.listByType(SYNC_JOB)) repos.jobs.delete(job.id);
    return closed;
  }

  /** Starts what is due (up to the parallel limit) and returns at once; `idle()` waits for it. */
  tick(): void {
    this.#initSchedules();
    const now = this.#now.toISOString();
    const { repos } = this.#ctx;
    for (const source of repos.syncSources.due(now, DUE_BATCH)) {
      if (this.#full()) return;
      this.#spawn(() => this.runDiscovery(source.id));
    }
    for (const link of repos.syncLinks.due(now, DUE_BATCH)) {
      if (this.#full()) return;
      if (this.#active.has(`link:${link.id}`)) continue;
      if (this.#held(link)) continue;
      this.#spawn(() => this.runLink(link.id));
    }
    // Sources and links in state `error` come back on their own, unless a person has to fix something.
    const due = (row: {
      status: string;
      next_run_at: string | null;
      last_error_code: string | null;
    }) => row.status === 'error' && lookedAfter(row) && !!row.next_run_at && row.next_run_at <= now;
    for (const source of repos.syncSources.list().filter(due)) {
      if (this.#full()) return;
      this.#spawn(() => this.runDiscovery(source.id));
    }
    for (const link of repos.syncLinks.list().filter(due)) {
      if (this.#full()) return;
      if (this.#active.has(`link:${link.id}`) || this.#held(link)) continue;
      this.#spawn(() => this.runLink(link.id));
    }
  }

  /** A pull or an earlier batch can be in flight while an owner changes the
   * direction, mapping, project access or destination. Check the effective right
   * to write immediately before each batch and comment, not only at job start. */
  #canWrite(link: SyncLinkRow, source: SyncSourceRow, stamp: string | null): boolean {
    const { repos } = this.#ctx;
    const current = repos.syncLinks.get(link.id);
    const src = repos.syncSources.get(source.id);
    if (
      !current ||
      !src ||
      current.direction !== 'two_way' ||
      current.status !== 'active' ||
      src.status !== 'active' ||
      current.project_id !== link.project_id ||
      current.board_id !== link.board_id ||
      current.source_id !== source.id ||
      src.connection_id !== source.connection_id ||
      current.conflict_rule !== link.conflict_rule ||
      this.#held(current) ||
      repos.projects.get(link.project_id)?.archived !== false ||
      hashValue(current.mapping) !== hashValue(link.mapping) ||
      hashValue(src.config) !== hashValue(source.config)
    )
      return false;
    if (src.connection_id) {
      const conn = repos.connections.get(src.connection_id);
      if (!conn?.secret_ref || conn.status === 'error' || revision(this.#ctx, conn.id) !== stamp)
        return false;
    }
    return true;
  }

  #stopWhenPaused(
    connector: Connector,
    link: SyncLinkRow,
    source: SyncSourceRow,
    stamp: string | null,
  ): Connector {
    const check = () => {
      if (!this.#canWrite(link, source, stamp)) throw new LinkPaused();
    };
    return {
      describe: () => connector.describe(),
      listBoards: (input, context) => connector.listBoards(input, context),
      pull: (input, context) => connector.pull(input, context),
      ...(connector.push
        ? {
            push: (input, context) => (check(), connector.push!(input, context)),
          }
        : {}),
      ...(connector.addComment
        ? {
            addComment: (input, context) => (check(), connector.addComment!(input, context)),
          }
        : {}),
    };
  }

  /** Whether a run with this key (`link:<id>`, `source:<id>`) could start now (for `live.ts`). */
  canStart(key: string): boolean {
    return !this.#active.has(key) && !this.#full();
  }

  /** Resolves when all runs started so far are finished. */
  async idle(): Promise<void> {
    while (this.#tasks.size > 0) await Promise.allSettled([...this.#tasks]);
  }

  /** Periodic `tick`; the timer does not keep the process alive. */
  start(intervalMs = 15_000): void {
    this.recover();
    this.#timer = setInterval(() => this.tick(), intervalMs);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.#timer);
    await this.idle();
  }

  #held(link: SyncLinkRow): boolean {
    if (!this.#deps.isHeld) return false;
    const source = this.#ctx.repos.syncSources.get(link.source_id);
    return !!source && this.#deps.isHeld(link, source);
  }

  #full(): boolean {
    return this.#active.size >= this.#maxParallel;
  }

  #spawn(work: () => Promise<RunOutcome>): void {
    const task = work()
      .catch((error: unknown) => this.#deps.log?.('Sync run failed unexpectedly', error))
      .finally(() => this.#tasks.delete(task));
    this.#tasks.add(task);
  }

  /** Links and sources with a schedule but no due time yet get their first run now. */
  #initSchedules(): void {
    const { repos } = this.#ctx;
    const now = this.#now.toISOString();
    const sources = repos.syncSources.list();
    const scheduled = new Set(
      sources.filter((s) => s.schedule && s.status === 'active').map((s) => s.id),
    );
    for (const source of sources) {
      if (scheduled.has(source.id) && source.next_run_at === null && source.last_run_at === null) {
        repos.syncSources.update(source.id, { next_run_at: now });
      }
    }
    for (const link of repos.syncLinks.list()) {
      if (
        link.status === 'active' &&
        link.next_run_at === null &&
        link.last_run_at === null &&
        scheduled.has(link.source_id)
      ) {
        repos.syncLinks.update(link.id, { next_run_at: now });
      }
    }
  }

  /** One run of a link, now (scheduled or manual): pull, then push for `two_way`. `busy` if it is already running. */
  async runLink(linkId: string, options: RunOptions = {}): Promise<RunOutcome> {
    const { repos } = this.#ctx;
    const found = repos.syncLinks.get(linkId);
    const source = found && repos.syncSources.get(found.source_id);
    const foundBoard = found && repos.syncBoards.get(found.board_id);
    if (!found || !source || !foundBoard) return { status: 'skipped', reason: 'missing' };
    if (found.status === 'paused' || source.status === 'paused') {
      return { status: 'skipped', reason: 'paused' };
    }
    if (this.#deps.isHeld?.(found, source)) return { status: 'skipped', reason: 'held' };
    return this.#exclusive(
      `link:${found.id}`,
      { kind: 'pull', link_id: found.id },
      async (heartbeat) => {
        // A renamed board is followed within the run.
        let link = found;
        let board = foundBoard;
        const started = this.#now;
        const run = repos.syncRuns.start(
          { source_id: source.id, link_id: link.id, kind: 'pull' },
          started.toISOString(),
        );
        options.onStart?.(run.id);
        const abort = this.#abortSignal();
        try {
          let connector: Connector;
          let stamp: string | null;
          let connectorContext: ConnectorContext;
          const pullEnv = { ctx: this.#ctx, now: () => this.#now, signal: abort.signal, heartbeat };
          let pulled: RunOutcome;
          try {
            stamp =
              source.connection_id && repos.connections.get(source.connection_id)?.secret_ref
                ? revision(this.#ctx, source.connection_id)
                : null;
            connector = await this.#connector(source);
            connectorContext = this.#connectorContext(source, abort.signal, 'sync.pull');
            const pull = () => pullLink(pullEnv, link, source, board, connector, connectorContext);
            const result = await pull().catch(async (error: unknown) => {
              const moved = await this.#relocated(error, link, source);
              if (!moved) throw error;
              ({ link, board } = moved);
              return pull();
            });
            const done = this.#now.toISOString();
            repos.syncRuns.finish(run.id, { status: 'succeeded', counts: result.counts }, done);
            repos.syncLinks.recordRun(link.id, {
              last_run_at: started.toISOString(),
              next_run_at: this.#nextRunAt(source, this.#now),
              last_error_code: result.truncated ? 'truncated' : null,
              cursor: null,
              status: repos.syncLinks.get(link.id)?.status === 'paused' ? 'paused' : 'active',
            });
            if (result.truncated)
              this.#audit('sync.run_truncated', link.id, { source_id: source.id });
            recordRun(this.#ctx, source.connector, 'pull', 'succeeded');
            pulled = { status: 'succeeded', runId: run.id, counts: result.counts, errorCode: null };
          } catch (error) {
            return this.#failLink(
              link,
              source,
              run.id,
              this.#classify(error, abort.signal),
              'pull',
            );
          }
          if (link.direction !== 'two_way' || !this.#canWrite(link, source, stamp)) return pulled;
          const sender = this.#stopWhenPaused(connector, link, source, stamp);

          // Push phase: its own run record, so its failures and counters are visible apart from the pull.
          const pushRun = repos.syncRuns.start(
            { source_id: source.id, link_id: link.id, kind: 'push' },
            this.#now.toISOString(),
          );
          try {
            const pushEnv = {
              ctx: this.#ctx,
              now: () => this.#now,
              signal: abort.signal,
              heartbeat,
              maxAttempts: this.#deps.pushMaxAttempts ?? this.#ctx.config.syncPushMaxAttempts,
              backoffBaseMs: this.#deps.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS,
              random: this.#deps.random,
              onDead: () => this.#deps.alert?.('sync_failing'),
            };
            const pushContext = this.#connectorContext(source, abort.signal, 'sync.push');
            const counts: PushCounts = {};
            const merge = (from: PushCounts) => {
              for (const [key, value] of Object.entries(from))
                counts[key] = (counts[key] ?? 0) + value;
            };
            let sent = await pushLink(pushEnv, link, source, board, sender, pushContext, {
              retryDead: options.retryDead === true,
            });
            merge(sent.counts);
            if (sent.conflicts > 0) {
              // The external side moved on while we were sending: read it again (the conflict rule is applied by
              // the pull), then send once more. Anything still open waits for the next run.
              const again = await pullLink(
                pullEnv,
                { ...link, cursor: null },
                source,
                board,
                connector,
                connectorContext,
              );
              counts['repulled'] = (counts['repulled'] ?? 0) + 1;
              merge(
                Object.fromEntries(
                  Object.entries(again.counts).map(([k, v]) => [`repull_${k}`, v]),
                ),
              );
              sent = await pushLink(pushEnv, link, source, board, sender, pushContext);
              merge(sent.counts);
            }
            const rejected = counts['push_rejected'] ?? 0;
            repos.syncRuns.finish(
              pushRun.id,
              rejected > 0
                ? { status: 'failed', counts, error_code: 'push_rejected' }
                : { status: 'succeeded', counts },
              this.#now.toISOString(),
            );
            if (rejected > 0) repos.syncLinks.update(link.id, { last_error_code: 'push_rejected' });
            recordRun(this.#ctx, source.connector, 'push', rejected > 0 ? 'failed' : 'succeeded');
            const all = pulled.status === 'succeeded' ? { ...pulled.counts, ...counts } : counts;
            return { status: 'succeeded', runId: pushRun.id, counts: all, errorCode: null };
          } catch (error) {
            if (error instanceof LinkPaused) {
              // Not a failure: what was not sent stays queued.
              repos.syncRuns.finish(
                pushRun.id,
                { status: 'succeeded', counts: {} },
                this.#now.toISOString(),
              );
              return pulled;
            }
            return this.#failLink(
              link,
              source,
              pushRun.id,
              this.#classify(error, abort.signal),
              'push',
            );
          }
        } finally {
          abort.dispose();
        }
      },
    );
  }

  /** Starts a run in the background and answers as soon as it is recorded (for the API: no long request). */
  runNow(linkId: string): Promise<{ runId: string }> {
    return this.#startNow((onStart) => this.runLink(linkId, { retryDead: true, onStart }), 'link');
  }

  /** Starts board discovery in the background and answers as soon as it is recorded. */
  discover(sourceId: string): Promise<{ runId: string }> {
    return this.#startNow((onStart) => this.#discovery(sourceId, onStart), 'source');
  }

  #startNow(
    work: (onStart: (runId: string) => void) => Promise<RunOutcome>,
    what: 'link' | 'source',
  ): Promise<{ runId: string }> {
    return new Promise((resolve, reject) => {
      const task = work((runId) => resolve({ runId }))
        .then((outcome) => {
          if (outcome.status === 'busy')
            reject(new AppError(409, 'sync.busy', 'Der Abgleich läuft gerade schon.'));
          else if (outcome.status === 'skipped')
            reject(
              outcome.reason === 'paused'
                ? new AppError(409, 'sync.link_paused', 'Die Verknüpfung ist pausiert.')
                : outcome.reason === 'held'
                  ? new AppError(
                      409,
                      'sync.link_held',
                      'Die Verknüpfung wartet auf die Umstellung des Issue-Abgleichs.',
                    )
                  : new AppError(
                      404,
                      what === 'link' ? 'sync.link_not_found' : 'sync.source_not_found',
                      'Nicht gefunden.',
                    ),
            );
          else resolve({ runId: outcome.runId });
        })
        .catch((error: unknown) => {
          this.#deps.log?.('Sync run failed unexpectedly', error);
          reject(error);
        })
        .finally(() => this.#tasks.delete(task));
      this.#tasks.add(task);
    });
  }

  /** Dry run of a link: reads only, writes nothing. */
  async previewLink(linkId: string, options: { limit: number }): Promise<SyncPreview> {
    const { repos } = this.#ctx;
    const link = repos.syncLinks.get(linkId);
    const source = link && repos.syncSources.get(link.source_id);
    const board = link && repos.syncBoards.get(link.board_id);
    if (!link || !source || !board)
      throw new AppError(404, 'sync.link_not_found', 'Die Verknüpfung gibt es nicht.');
    const abort = this.#abortSignal();
    try {
      const connector = await this.#connector(source);
      return await previewLinkNow(
        { ctx: this.#ctx, signal: abort.signal },
        link,
        board,
        connector,
        this.#connectorContext(source, abort.signal, 'sync.preview'),
        options.limit,
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      const failure = this.#classify(error, abort.signal);
      throw new AppError(
        failure.kind === 'transient' || failure.kind === 'rate_limited' ? 503 : 502,
        'sync.preview_failed',
        'Der Probelauf konnte das externe System nicht lesen.',
      );
    } finally {
      abort.dispose();
    }
  }

  /** Settles an open conflict on the chosen side (the route writes the audit entry). */
  async resolveConflict(
    conflictId: string,
    choice: 'external' | 'local',
    actor: string,
  ): Promise<void> {
    const { repos } = this.#ctx;
    const conflict = repos.syncConflicts.get(conflictId);
    const link = conflict && repos.syncLinks.get(conflict.link_id);
    const source = link && repos.syncSources.get(link.source_id);
    const board = link && repos.syncBoards.get(link.board_id);
    const item = conflict && repos.syncItems.get(conflict.item_id);
    if (!conflict || !link || !source || !board || !item)
      throw new AppError(404, 'sync.conflict_not_found', 'Den Konflikt gibt es nicht.');
    if (conflict.state !== 'open')
      throw new AppError(409, 'sync.conflict_resolved', 'Der Konflikt ist schon gelöst.');
    const outcome = await this.#exclusive(
      `link:${link.id}`,
      { kind: 'resolve', link_id: link.id },
      async () => {
        const abort = this.#abortSignal();
        try {
          const connector = await this.#connector(source);
          await resolveConflictNow(
            { ctx: this.#ctx, now: () => this.#now, signal: abort.signal },
            link,
            source,
            board,
            connector,
            this.#connectorContext(source, abort.signal, 'sync.resolve'),
            conflict,
            item,
            choice,
            actor,
          );
          return { status: 'resolved' as const };
        } catch (error) {
          if (error instanceof AppError) throw error;
          throw new AppError(
            409,
            'sync.cannot_resolve',
            'Der Konflikt lässt sich gerade nicht lösen.',
          );
        } finally {
          abort.dispose();
        }
      },
    );
    if (outcome.status === 'busy')
      throw new AppError(409, 'sync.busy', 'Der Abgleich läuft gerade schon.');
  }

  /** Both current values of an open conflict, read afresh and shortened (display only, writes nothing). */
  async conflictValues(conflictId: string): Promise<ConflictValues> {
    const { repos } = this.#ctx;
    const conflict = repos.syncConflicts.get(conflictId);
    const link = conflict && repos.syncLinks.get(conflict.link_id);
    const source = link && repos.syncSources.get(link.source_id);
    const board = link && repos.syncBoards.get(link.board_id);
    const item = conflict && repos.syncItems.get(conflict.item_id);
    if (!conflict || !link || !source || !board || !item)
      throw new AppError(404, 'sync.conflict_not_found', 'Den Konflikt gibt es nicht.');
    const abort = this.#abortSignal();
    try {
      let connector: Connector;
      try {
        connector = await this.#connector(source);
      } catch {
        const card = item.card_id ? repos.cards.get(item.card_id) : undefined;
        return {
          field: conflict.field,
          local: card && !card.archived ? '' : null,
          external: null,
          external_error: 'unreadable',
        };
      }
      return await readConflictValues(
        { ctx: this.#ctx, now: () => this.#now, signal: abort.signal },
        link,
        board,
        connector,
        this.#connectorContext(source, abort.signal, 'sync.conflict_values'),
        conflict,
        item,
      );
    } finally {
      abort.dispose();
    }
  }

  /** Open hints of a card with both current values (one external read per item). Writes nothing. */
  async cardHints(projectId: string, cardId: string): Promise<CardHints> {
    const groups = openHints(this.#ctx, projectId, cardId);
    const abort = this.#abortSignal();
    try {
      return await readHintValues(
        { ctx: this.#ctx, now: () => this.#now, signal: abort.signal },
        cardId,
        groups,
        (source) => this.#external(source, abort.signal, 'sync.conflict_values'),
        async (source) => {
          try {
            const connector = await this.#connector(source);
            return (
              connector.push !== undefined && connector.describe().capabilities.includes('push')
            );
          } catch {
            return false;
          }
        },
      );
    } finally {
      abort.dispose();
    }
  }

  /** Takes over or dismisses exactly the named open hints of a card (the route writes the audit entry). */
  async resolveHints(
    projectId: string,
    cardId: string,
    hints: { id: string; seen: string }[],
    choice: 'external' | 'local',
    actor: string,
  ): Promise<{ resolved: number }> {
    const wanted = new Map(hints.map((h) => [h.id, h.seen]));
    const select = (): HintGroup[] => {
      const groups = openHints(this.#ctx, projectId, cardId)
        .map((g) => ({ ...g, conflicts: g.conflicts.filter((c) => wanted.has(c.id)) }))
        .filter((g) => g.conflicts.length > 0);
      if (groups.reduce((n, g) => n + g.conflicts.length, 0) !== wanted.size) {
        throw new AppError(409, 'sync.conflict_resolved', 'Der Konflikt ist schon gelöst.');
      }
      return groups;
    };
    const groups = select();
    const abort = this.#abortSignal();
    const run = async () => {
      // Read again under the lock: a run may have settled a hint in the meantime.
      await resolveHintsNow(
        { ctx: this.#ctx, now: () => this.#now, signal: abort.signal },
        cardId,
        select(),
        choice,
        wanted,
        actor,
        (source) => this.#external(source, abort.signal, 'sync.resolve'),
      );
      return { status: 'resolved' as const };
    };
    try {
      // Dismissing only closes rows; taking over must not race a run of the same link.
      let work: () => Promise<{ status: 'resolved' | 'busy' }> = run;
      if (choice === 'external') {
        for (const linkId of new Set(groups.map((g) => g.link.id))) {
          const inner = work;
          work = () =>
            this.#exclusive(`link:${linkId}`, { kind: 'resolve', link_id: linkId }, inner);
        }
      }
      if ((await work()).status === 'busy') {
        throw new AppError(409, 'sync.busy', 'Der Abgleich läuft gerade schon.');
      }
      if (choice === 'local') {
        for (const { link } of groups) this.#announce({ link_id: link.id }, 'idle');
      }
      return { resolved: wanted.size };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(409, 'sync.cannot_resolve', 'Der Konflikt lässt sich gerade nicht lösen.');
    } finally {
      abort.dispose();
    }
  }

  async #external(source: SyncSourceRow, signal: AbortSignal, purpose: string) {
    return {
      connector: await this.#connector(source),
      context: this.#connectorContext(source, signal, purpose),
    };
  }

  /** Board discovery of a source, now. */
  runDiscovery(sourceId: string): Promise<RunOutcome> {
    return this.#discovery(sourceId);
  }

  #discovery(sourceId: string, onStart?: (runId: string) => void): Promise<RunOutcome> {
    const work = this.#discoverNow(sourceId, onStart);
    if (!this.#discoveries.has(sourceId)) {
      const settled = work.catch(() => undefined);
      this.#discoveries.set(sourceId, settled);
      void settled.then(() => this.#discoveries.delete(sourceId));
    }
    return work;
  }

  /**
   * A board that is not found may just have been renamed: the link is looked at again after discovery, before
   * anything is reported. `null`: nothing moved.
   */
  async #relocated(error: unknown, link: SyncLinkRow, source: SyncSourceRow) {
    if (!isSyncError(error) || error.kind !== 'not_found') return null;
    const moved = () => {
      const now = this.#ctx.repos.syncLinks.get(link.id);
      const board = now && this.#ctx.repos.syncBoards.get(now.board_id);
      return now && board && now.board_id !== link.board_id ? { link: now, board } : null;
    };
    await this.#discoveries.get(source.id);
    const already = moved();
    if (already) return already;
    const outcome = await this.runDiscovery(source.id);
    // Without the board list nobody knows yet: try again later instead of reporting a lost board.
    if (outcome.status === 'failed')
      throw new SyncError('transient', 'The board could not be looked for.');
    return moved();
  }

  async #discoverNow(sourceId: string, onStart?: (runId: string) => void): Promise<RunOutcome> {
    const { repos } = this.#ctx;
    const source = repos.syncSources.get(sourceId);
    if (!source) return { status: 'skipped', reason: 'missing' };
    if (source.status === 'paused') return { status: 'skipped', reason: 'paused' };
    return this.#exclusive(
      `source:${source.id}`,
      { kind: 'discover', source_id: source.id },
      async (heartbeat) => {
        const started = this.#now;
        const run = repos.syncRuns.start(
          { source_id: source.id, kind: 'discover' },
          started.toISOString(),
        );
        onStart?.(run.id);
        const abort = this.#abortSignal();
        try {
          const connector = await this.#connector(source);
          const connectorContext = this.#connectorContext(source, abort.signal, 'sync.discover');
          const result = await discoverBoards(
            {
              ctx: this.#ctx,
              now: () => this.#now,
              signal: abort.signal,
              heartbeat,
              ...(this.#deps.profileFor ? { profileFor: this.#deps.profileFor } : {}),
            },
            source,
            connector,
            connectorContext,
          );
          repos.syncRuns.finish(
            run.id,
            { status: 'succeeded', counts: result.counts },
            this.#now.toISOString(),
          );
          repos.syncSources.recordRun(source.id, {
            last_run_at: started.toISOString(),
            next_run_at: this.#nextRunAt(source, this.#now),
            last_error_code: result.truncated ? 'truncated' : null,
            status: repos.syncSources.get(source.id)?.status === 'paused' ? 'paused' : 'active',
          });
          recordRun(this.#ctx, source.connector, 'discover', 'succeeded');
          return { status: 'succeeded', runId: run.id, counts: result.counts, errorCode: null };
        } catch (error) {
          return this.#failSource(source, run.id, this.#classify(error, abort.signal));
        } finally {
          abort.dispose();
        }
      },
    );
  }

  // --- exclusivity and lease -------------------------------------------------------------------------------

  async #exclusive<T extends { status: string }>(
    key: string,
    payload: Record<string, string>,
    work: (heartbeat: () => void) => Promise<T>,
  ): Promise<T | { status: 'busy' }> {
    const { repos } = this.#ctx;
    if (this.#active.has(key)) return { status: 'busy' };
    const nowMs = this.#now.getTime();
    for (const job of repos.jobs.listByType(SYNC_JOB)) {
      if (job.payload['key'] !== key) continue;
      // A lease that has not expired belongs to a live run; an expired one is a leftover of a crash.
      if (job.lease_until && Date.parse(job.lease_until) > nowMs) return { status: 'busy' };
      repos.jobs.delete(job.id);
    }
    const leaseMs = this.#deps.leaseMs ?? DEFAULT_LEASE_MS;
    const lease = () => new Date(this.#now.getTime() + leaseMs).toISOString();
    const job = repos.jobs.create({
      type: SYNC_JOB,
      run_at: new Date(nowMs).toISOString(),
      lease_until: lease(),
      payload: { key, ...payload },
    });
    this.#active.add(key);
    this.#announce(payload, 'running');
    const heartbeat = () => void repos.jobs.update(job.id, { lease_until: lease() });
    const timer = setInterval(heartbeat, Math.max(1000, leaseMs / 3));
    timer.unref();
    try {
      return await work(heartbeat);
    } finally {
      clearInterval(timer);
      this.#active.delete(key);
      repos.jobs.delete(job.id);
      this.#announce(payload, 'idle');
    }
  }

  /** Live update for the project's dialog: the link and its state only, never any content. */
  #announce(payload: Record<string, string>, state: 'running' | 'idle'): void {
    const linkId = payload['link_id'];
    if (!linkId) return;
    const link = this.#ctx.repos.syncLinks.get(linkId);
    if (!link) return;
    this.#ctx.events.publish({
      type: 'sync.link',
      project_id: link.project_id,
      data: { link_id: link.id, state },
    });
  }

  #abortSignal(): { signal: AbortSignal; dispose: () => void } {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      this.#deps.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS,
    );
    timer.unref();
    return { signal: controller.signal, dispose: () => clearTimeout(timer) };
  }

  // --- connector -------------------------------------------------------------------------------------------

  async #connector(source: SyncSourceRow): Promise<Connector> {
    const factory = this.#deps.resolveConnector(source.connector);
    if (!factory) throw new SyncError('invalid_config', 'Connector is not available.');
    return factory.create(source.config);
  }

  #connectorContext(source: SyncSourceRow, signal: AbortSignal, purpose: string): ConnectorContext {
    if (this.#deps.contextFor) return this.#deps.contextFor(source, signal);
    const ctx = this.#ctx;
    const credentials = sourceCredentials(ctx, source, purpose, () => this.#now.getTime());
    const log = this.#deps.log;
    const note = (message: string) => log?.(message);
    return {
      fetch: ctx.fetcher,
      credentials,
      logger: { debug: () => {}, info: note, warn: note, error: note },
      now: () => this.#now,
      signal,
    };
  }

  #classify(error: unknown, signal: AbortSignal): Failure {
    if (isSyncError(error)) {
      return { kind: error.kind, retryAfterMs: error.retryAfterMs ?? 0 };
    }
    // Aborted by the run's time limit: try again later. Anything else is a defect of the connector.
    return { kind: signal.aborted ? 'transient' : 'permanent', retryAfterMs: 0 };
  }

  // --- failure handling ------------------------------------------------------------------------------------

  #consecutive(runs: { status: string; error_code: string | null }[]): number {
    let n = 0;
    for (const run of runs) {
      if (
        run.status !== 'failed' ||
        (run.error_code !== 'transient' && run.error_code !== 'rate_limited')
      )
        break;
      n += 1;
    }
    return n;
  }

  /** `retry_at` for a retryable failure, or `null` if the failure is final. */
  #retryAt(failure: Failure, attempts: number): { at: string; final: boolean } | null {
    const now = this.#now.getTime();
    if (failure.kind === 'rate_limited') {
      return {
        at: new Date(now + Math.max(failure.retryAfterMs, 1000)).toISOString(),
        final: false,
      };
    }
    if (failure.kind === 'transient') {
      const wait = Math.min(
        MAX_BACKOFF_MS,
        backoffMs(
          Math.max(0, attempts - 1),
          this.#deps.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS,
          this.#deps.random,
        ),
      );
      return { at: new Date(now + wait).toISOString(), final: attempts >= TRANSIENT_LIMIT };
    }
    return null;
  }

  #failLink(
    link: SyncLinkRow,
    source: SyncSourceRow,
    runId: string,
    failure: Failure,
    kind: 'pull' | 'push',
  ): RunOutcome {
    const { repos } = this.#ctx;
    repos.syncRuns.finish(
      runId,
      { status: 'failed', counts: {}, error_code: failure.kind },
      this.#now.toISOString(),
    );
    const attempts = this.#consecutive(repos.syncRuns.latestByLink(link.id, TRANSIENT_LIMIT + 2));
    const retry = this.#retryAt(failure, attempts);
    const failing = retry === null || retry.final;
    // The link may have been paused while the run was under way: that stays.
    const before = repos.syncLinks.get(link.id)?.status ?? link.status;
    const paused = before === 'paused';
    repos.syncLinks.recordRun(link.id, {
      last_run_at: link.last_run_at ?? this.#now.toISOString(),
      next_run_at: failing ? this.#errorRetryAt(source, failure, attempts) : retry.at,
      last_error_code: failure.kind,
      status: paused ? 'paused' : failing ? 'error' : before,
    });
    this.#audit('sync.run_failed', link.id, { source_id: source.id, code: failure.kind });
    if (failing && !paused && before !== 'error') {
      this.#audit('sync.link_failing', link.id, { source_id: source.id, code: failure.kind });
      this.#deps.alert?.('sync_failing');
    }
    recordRun(this.#ctx, source.connector, kind, 'failed');
    return { status: 'failed', runId, counts: {}, errorCode: failure.kind };
  }

  #failSource(source: SyncSourceRow, runId: string, failure: Failure): RunOutcome {
    const { repos } = this.#ctx;
    repos.syncRuns.finish(
      runId,
      { status: 'failed', counts: {}, error_code: failure.kind },
      this.#now.toISOString(),
    );
    const recent = repos.syncRuns
      .latestBySource(source.id, TRANSIENT_LIMIT + 2)
      .filter((run) => run.kind === 'discover');
    const attempts = this.#consecutive(recent);
    const retry = this.#retryAt(failure, attempts);
    const failing = retry === null || retry.final;
    const before = repos.syncSources.get(source.id)?.status ?? source.status;
    const paused = before === 'paused';
    repos.syncSources.recordRun(source.id, {
      last_run_at: source.last_run_at ?? this.#now.toISOString(),
      next_run_at: failing ? this.#errorRetryAt(source, failure, attempts) : retry.at,
      last_error_code: failure.kind,
      status: paused ? 'paused' : failing ? 'error' : before,
    });
    this.#audit('sync.run_failed', source.id, { source_id: source.id, code: failure.kind });
    if (failing && !paused && before !== 'error') {
      this.#audit('sync.source_failing', source.id, { code: failure.kind });
      this.#deps.alert?.('sync_failing');
    }
    recordRun(this.#ctx, source.connector, 'discover', 'failed');
    return { status: 'failed', runId, counts: {}, errorCode: failure.kind };
  }

  /** When a failing source or link is tried again; `null` without a schedule or if a person has to act. */
  #errorRetryAt(source: SyncSourceRow, failure: Failure, attempts: number): string | null {
    if (!source.schedule || !retriesByItself(failure.kind)) return null;
    return new Date(this.#now.getTime() + errorWaitMs(Math.max(1, attempts))).toISOString();
  }

  #audit(action: string, target: string, details: Record<string, string>): void {
    this.#ctx.repos.auditLog.create({ actor: 'system', action, target, details });
  }

  /** Next due time from the source's schedule (cron text or a stored cron schedule), or `null` for manual only. */
  #nextRunAt(source: SyncSourceRow, from: Date): string | null {
    return nextRunAt(source.schedule, this.#ctx.repos.settings.getValue('timezone'), from);
  }
}

/** Parses a source schedule: a cron expression (zone from the instance setting) or a JSON cron schedule. */
export function nextRunAt(schedule: string | null, tz: string, from: Date): string | null {
  if (!schedule) return null;
  try {
    let cron: CronSchedule;
    if (schedule.trimStart().startsWith('{')) {
      const parsed = scheduleSchema.parse(JSON.parse(schedule));
      if (!('cron' in parsed)) return null;
      cron = parsed;
    } else {
      cron = { cron: schedule.trim(), tz: tz || 'UTC', until: null };
    }
    return nextRun(cron, from)?.toISOString() ?? null;
  } catch {
    return null;
  }
}
