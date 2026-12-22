/**
 * Issue mirroring (PLAN 10.3), per project `off` (default), `import` or `two_way`.
 *
 * - `import`: every open issue of the project's GitHub repositories becomes a card, once.
 * - `two_way`: additionally title, text, open/closed (= column with role `done`) and comments of
 *   linked cards are kept equal. Cards without an issue never become issues.
 *
 * Echoes: for each card the last seen values of both sides are stored separately; only a side that
 * differs from its own last value has changed. If both changed, the later change wins and the
 * history keeps both.
 *
 * Issue texts are untrusted. Nothing done here starts a run (`ISSUE_SYNC_ACTOR`), and imported
 * comments are stored as `system`, which keeps them out of agent prompts.
 */
import {
  createGithubProvider,
  ProviderError,
  type GitProvider,
  type IssueInfo,
  type RepoRef,
} from '@werkbank/providers';
import type { Actor, Card, CardUpdate, Column, Project, ProjectRepo } from '@werkbank/shared';
import { addComment, createCard, moveCard, updateCard } from '../board/cards.ts';
import { apiCard } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import {
  appSelection,
  githubAppProviderFetch,
  githubAppToken,
  isGithubApp,
} from '../git/github-app.ts';
import { TRIGGER_JOB } from '../runs/triggers.ts';
import { ISSUE_SYNC_ACTOR } from './actor.ts';

/** Sync state of a card, stored in the settings table (keeps it out of the card itself). */
const stateKey = (cardId: string) => `issue_sync.${cardId}`;

interface SyncState {
  issue: { title: string; body: string; state: IssueInfo['state'] };
  card: { title: string; body: string; done: boolean };
  /** False while the project is not two-way; comments written meanwhile are not published. */
  live: boolean;
  /** `updated_at` of the issue when its comments were read last. */
  commentsAt: string | null;
  remoteComments: number[];
  localComments: string[];
}

export interface SyncFilter {
  projectId?: string;
  repo?: RepoRef;
}

export interface SyncResult {
  imported: number;
  /** German messages for the owner. */
  errors: string[];
}

type ProviderFactory = (token: string) => GitProvider;
type Mode = 'off' | 'import' | 'two_way';

const TITLE_MAX = 300;
const ISSUE_PATH = /\/([^/]+)\/([^/]+)\/issues\/(\d+)$/;

const issueKey = (owner: string, name: string, number: number | string) =>
  `${owner}/${name}#${number}`.toLowerCase();

/** Repository and number of the issue a card stands for, however the link was created. */
function linkedIssue(card: Card): string | null {
  const ref = card.external_ref;
  if (ref?.provider !== 'github' || ref.type !== 'issue') return null;
  const match = ISSUE_PATH.exec(ref.url ?? '');
  return match ? issueKey(match[1]!, match[2]!, match[3]!) : ref.id.toLowerCase();
}

const cardTitle = (issue: IssueInfo) =>
  issue.title.trim().slice(0, TITLE_MAX) || `Issue #${issue.number}`;

export class IssueSyncService {
  #ctx: AppContext;
  #factory: ProviderFactory = (token) => createGithubProvider({ token });
  #queue: Promise<unknown> = Promise.resolve();
  /** Passes that are queued but have not started; further requests join them. */
  #waiting = new Map<string, Promise<SyncResult>>();
  log: (message: string) => void = () => {};

  constructor(ctx: AppContext) {
    this.#ctx = ctx;
  }

  setProviderFactory(factory: ProviderFactory): void {
    this.#factory = factory;
  }

  /** Passes run one after the other, so a card is never created or written twice at once. */
  sync(filter: SyncFilter = {}): Promise<SyncResult> {
    const key = JSON.stringify([filter.projectId, filter.repo?.owner, filter.repo?.name]);
    const waiting = this.#waiting.get(key);
    if (waiting) return waiting;
    const pass = this.#queue.then(() => {
      this.#waiting.delete(key);
      return this.#sync(filter);
    });
    this.#waiting.set(key, pass);
    this.#queue = pass.catch(() => {});
    return pass;
  }

  async #sync(filter: SyncFilter): Promise<SyncResult> {
    const result: SyncResult = { imported: 0, errors: [] };
    // One provider (and one audit entry for the token) per connection and pass (D-54).
    const providers = new Map<string, GitProvider>();
    for (const project of this.#ctx.repos.projects.list()) {
      if (project.archived || (filter.projectId && project.id !== filter.projectId)) continue;
      const mode: Mode = project.defaults.issue_sync ?? 'off';
      if (mode !== 'two_way') this.#pause(project);
      if (mode === 'off') continue;
      for (const repo of this.#ctx.repos.projectRepos.listByProject(project.id)) {
        if (repo.provider !== 'github') continue;
        const wanted = filter.repo;
        if (wanted && issueKey(repo.owner, repo.name, 0) !== issueKey(wanted.owner, wanted.name, 0))
          continue;
        try {
          const provider = await this.#provider(providers, repo, mode);
          if (!provider) {
            result.errors.push(`${repo.owner}/${repo.name}: Keine GitHub-Verbindung gewählt.`);
            continue;
          }
          await this.#syncRepo(provider, project, repo, mode, result);
        } catch (error) {
          const message = this.#ctx.redactor.redact(
            `${repo.owner}/${repo.name}: ${(error as Error).message}`,
          );
          result.errors.push(message);
          this.log(`Issue-Abgleich ${message}`);
          if (error instanceof ProviderError && error.code === 'rate_limited') return result;
        }
      }
    }
    return result;
  }

  async #provider(
    cache: Map<string, GitProvider>,
    repo: ProjectRepo,
    mode: Mode,
  ): Promise<GitProvider | null> {
    const all = repo.connection_id ? [] : this.#ctx.repos.connections.listByType('github');
    const id = repo.connection_id ?? (all.length === 1 ? all[0]!.id : null);
    if (!id) return null;
    if (isGithubApp(this.#ctx, id)) {
      const token = await githubAppToken(
        this.#ctx,
        id,
        repo,
        { actor: 'system', purpose: 'git.issues' },
        mode === 'two_way' ? 'issues' : 'read',
      );
      return createGithubProvider({ token, fetcher: githubAppProviderFetch(this.#ctx, id, repo) });
    }
    if (this.#ctx.repos.connections.get(id)?.type !== 'github') return null;
    let provider = cache.get(id);
    if (!provider) {
      const token = this.#ctx.connections.getSecret(id, {
        actor: 'system',
        purpose: 'git.issues',
      });
      cache.set(id, (provider = this.#factory(token)));
    }
    return provider;
  }

  async #syncRepo(
    provider: GitProvider,
    project: Project,
    repo: ProjectRepo,
    mode: 'import' | 'two_way',
    result: SyncResult,
  ): Promise<void> {
    const issues = await provider.listIssues(repo, { state: mode === 'import' ? 'open' : 'all' });
    // Archived cards count too: their issue must not be imported again.
    const linked = new Map<string, string>();
    for (const card of this.#ctx.repos.cards.search({ project_id: project.id })) {
      const key = linkedIssue(card);
      if (key) linked.set(key, card.id);
    }
    // Oldest first, so that card numbers follow issue numbers.
    for (const issue of issues.toSorted((a, b) => a.number - b.number)) {
      const cardId = linked.get(issueKey(repo.owner, repo.name, issue.number));
      if (!cardId) {
        if (issue.state !== 'open') continue;
        const created = this.#import(project, repo, issue);
        if (!created) continue;
        result.imported++;
        if (mode === 'two_way') await this.#comments(provider, repo, issue, created);
      } else if (mode === 'two_way') {
        await this.#mirror(provider, project, repo, issue, cardId);
      }
    }
  }

  /** Import one explicitly selected issue through the same link as the optional mirror. */
  importSelected(project: Project, repo: ProjectRepo, issue: IssueInfo, actor: Actor) {
    if (!repo.connection_id)
      throw new AppError(409, 'github-app.not_bound', 'Repository nicht verbunden.');
    appSelection(this.#ctx, repo.connection_id, repo);
    return this.#ctx.db.transaction(() => {
      const key = issueKey(repo.owner, repo.name, issue.number);
      const existing = this.#ctx.repos.cards
        .search({ project_id: project.id })
        .find((card) => linkedIssue(card) === key);
      if (existing) return { card: existing, created: false };
      const id = this.#import(project, repo, issue);
      if (!id) throw new AppError(409, 'github-app.no_columns', 'Das Projekt hat keine Spalten.');
      this.#ctx.repos.auditLog.create({
        actor,
        action: 'github-app.issue_imported',
        target: id,
        details: { repository_id: repo.id, issue: issue.number },
      });
      return { card: this.#ctx.repos.cards.get(id)!, created: true };
    });
  }

  #import(project: Project, repo: ProjectRepo, issue: IssueInfo): string | null {
    const columns = this.#ctx.repos.columns.listByProject(project.id);
    const column =
      openColumn(columns) ?? columns.find((c) => c.trigger?.on_enter !== 'start_run') ?? columns[0];
    if (!column) return null;
    const created = createCard(
      this.#ctx,
      project,
      { column_id: column.id, title: cardTitle(issue), body: issue.body, labels: issue.labels },
      ISSUE_SYNC_ACTOR,
    );
    const card = this.#ctx.repos.cards.update(created.id, {
      external_ref: {
        provider: 'github',
        type: 'issue',
        id: `${repo.owner}/${repo.name}#${issue.number}`,
        url: issue.url,
      },
    })!;
    this.#save(card.id, {
      issue: { title: issue.title, body: issue.body, state: issue.state },
      card: { title: card.title, body: card.body, done: false },
      live: project.defaults.issue_sync === 'two_way',
      commentsAt: null,
      remoteComments: [],
      localComments: [],
    });
    this.#publish(project, card);
    return card.id;
  }

  async #mirror(
    provider: GitProvider,
    project: Project,
    repo: ProjectRepo,
    issue: IssueInfo,
    cardId: string,
  ): Promise<void> {
    const card = this.#ctx.repos.cards.get(cardId);
    if (!card || card.archived) return;
    const columns = this.#ctx.repos.columns.listByProject(project.id);
    const doneColumn = columns.find((c) => c.role === 'done');
    const isDone = (c: Card) => columns.find((col) => col.id === c.column_id)?.role === 'done';
    const local = { title: card.title, body: card.body, done: isDone(card) };

    let state = this.#load(card.id);
    if (!state?.live) {
      // Start of two-way mirroring: nothing existing is overwritten, old local comments stay here.
      const localComments = this.#ctx.repos.cardComments.listByCard(card.id).map((c) => c.id);
      state = state
        ? { ...state, live: true, localComments: [...state.localComments, ...localComments] }
        : {
            issue: { title: issue.title, body: issue.body, state: issue.state },
            card: local,
            live: true,
            commentsAt: null,
            remoteComments: [],
            localComments,
          };
      this.#save(card.id, state);
    }

    const push: { title?: string; body?: string; state?: IssueInfo['state'] } = {};
    const pull: CardUpdate = {};
    let pullDone: boolean | null = null;
    const remoteAt = Date.parse(issue.updated_at ?? '') || Date.now();
    const conflicts: { field: string; werkbank: string; github: string; winner: string }[] = [];
    /** `true` if the local side wins. */
    const resolve = (field: string, werkbank: string, github: string, localAt: number) => {
      const wins = localAt > remoteAt;
      conflicts.push({ field, werkbank, github, winner: wins ? 'Werkbank' : 'GitHub' });
      return wins;
    };

    for (const field of ['title', 'body'] as const) {
      const localChanged = local[field] !== state.card[field];
      const remoteChanged = issue[field] !== state.issue[field];
      if (localChanged && remoteChanged && local[field] === issue[field]) {
        state.card[field] = local[field];
        state.issue[field] = issue[field];
      } else if (
        localChanged &&
        (!remoteChanged || resolve(field, local[field], issue[field], this.#changedAt(card, field)))
      ) {
        push[field] = this.#ctx.redactor.redact(local[field]);
      } else if (remoteChanged) {
        pull[field] = field === 'title' ? cardTitle(issue) : issue.body;
      }
    }

    if (doneColumn) {
      const closed = issue.state === 'closed';
      const localChanged = local.done !== state.card.done;
      const remoteChanged = issue.state !== state.issue.state;
      const word = (done: boolean) => (done ? 'erledigt' : 'offen');
      if (localChanged && remoteChanged && local.done === closed) {
        state.card.done = local.done;
        state.issue.state = issue.state;
      } else if (
        localChanged &&
        (!remoteChanged ||
          resolve('state', word(local.done), word(closed), this.#changedAt(card, 'column')))
      ) {
        push.state = local.done ? 'closed' : 'open';
      } else if (remoteChanged) {
        pullDone = closed;
      }
    }

    // Push first: if it fails, nothing has changed here and the next pass tries again.
    if (Object.keys(push).length > 0) {
      const updated = await provider.updateIssue(repo, issue.number, push);
      for (const field of ['title', 'body'] as const) {
        if (push[field] === undefined) continue;
        state.issue[field] = updated[field];
        state.card[field] = local[field];
      }
      if (push.state) {
        state.issue.state = updated.state;
        state.card.done = local.done;
      }
    }

    // The card may have changed while we were waiting; then the next pass decides again.
    const current = this.#ctx.repos.cards.get(card.id);
    if (!current || current.archived) return;
    for (const field of ['title', 'body'] as const) {
      const value = pull[field];
      if (value === undefined) continue;
      if (current[field] !== local[field]) delete pull[field];
      else {
        state.card[field] = value;
        state.issue[field] = issue[field];
      }
    }
    if (Object.keys(pull).length > 0) {
      // A start that still waits for dependencies must not pick up foreign text by itself.
      this.#dropPendingStart(card.id);
      updateCard(this.#ctx, card.id, pull, ISSUE_SYNC_ACTOR);
    }
    if (pullDone !== null && isDone(current) === local.done) {
      const target = pullDone ? doneColumn : openColumn(columns);
      if (target && isDone(current) !== pullDone) {
        moveCard(this.#ctx, card.id, { column_id: target.id }, ISSUE_SYNC_ACTOR);
      }
      state.card.done = pullDone;
      state.issue.state = issue.state;
    }
    this.#save(card.id, state);
    for (const payload of conflicts) {
      this.#ctx.repos.cardEvents.create({
        card_id: card.id,
        type: 'issue_conflict',
        actor: ISSUE_SYNC_ACTOR,
        payload,
      });
    }
    if (conflicts.length > 0) this.#publish(project, this.#ctx.repos.cards.get(card.id)!);
    await this.#comments(provider, repo, issue, card.id);
  }

  async #comments(
    provider: GitProvider,
    repo: ProjectRepo,
    issue: IssueInfo,
    cardId: string,
  ): Promise<void> {
    const state = this.#load(cardId);
    if (!state || !provider.listIssueComments) return;
    // A new comment changes `updated_at`, so unchanged issues cost no request.
    if (!issue.updated_at || issue.updated_at !== state.commentsAt) {
      for (const comment of await provider.listIssueComments(repo, issue.number)) {
        if (state.remoteComments.includes(comment.id)) continue;
        const body = `**@${comment.author} auf GitHub:**\n\n${comment.body}`;
        const added = addComment(this.#ctx, cardId, { body, kind: 'comment' }, 'system');
        state.remoteComments.push(comment.id);
        state.localComments.push(added.id);
        this.#save(cardId, state);
      }
      state.commentsAt = issue.updated_at ?? null;
      this.#save(cardId, state);
    }
    for (const comment of this.#ctx.repos.cardComments.listByCard(cardId)) {
      // `system` covers notices of the Werkbank and what came from GitHub.
      if (comment.author === 'system' || state.localComments.includes(comment.id)) continue;
      const body = this.#ctx.redactor.redact(comment.body);
      const posted = await provider.commentIssue(repo, issue.number, body);
      if (posted) state.remoteComments.push(posted.id);
      state.localComments.push(comment.id);
      // Saved after each one, so that a failure never posts a comment twice.
      this.#save(cardId, state);
    }
  }

  /** When the card's field (or column) was changed last, from its history. */
  #changedAt(card: Card, field: 'title' | 'body' | 'column'): number {
    const event = this.#ctx.repos.cardEvents.listByCard(card.id).findLast((e) => {
      if (field === 'column') return e.type === 'moved';
      return e.type === 'updated' && (e.payload['fields'] as string[]).includes(field);
    });
    return Date.parse(event?.created_at ?? card.created_at);
  }

  #dropPendingStart(cardId: string): void {
    for (const job of this.#ctx.repos.jobs.listByType(TRIGGER_JOB)) {
      if (job.payload['card_id'] !== cardId) continue;
      this.#ctx.repos.jobs.delete(job.id);
      const body =
        'Der Issue-Text wurde auf GitHub geändert. Der wartende Start wurde zurückgenommen.';
      addComment(this.#ctx, cardId, { body, kind: 'comment' }, 'system');
    }
  }

  #pause(project: Project): void {
    const cards = this.#ctx.repos.cards.search({ project_id: project.id });
    for (const card of cards) {
      if (!linkedIssue(card)) continue;
      const state = this.#load(card.id);
      if (state?.live) this.#save(card.id, { ...state, live: false });
    }
  }

  #load(cardId: string): SyncState | null {
    const row = this.#ctx.repos.settings.findByKey(stateKey(cardId));
    return (row?.value as SyncState | undefined) ?? null;
  }

  #save(cardId: string, state: SyncState): void {
    this.#ctx.repos.settings.setValue(stateKey(cardId), state);
  }

  #publish(project: Project, card: Card): void {
    this.#ctx.events.publish({
      type: 'card.updated',
      project_id: project.id,
      data: { card: apiCard(project, card), actor: ISSUE_SYNC_ACTOR },
    });
  }
}

/** Where open issues live: ideas, else the to-do column. */
const openColumn = (columns: Column[]) =>
  columns.find((c) => c.role === 'backlog') ?? columns.find((c) => c.role === 'todo');

const services = new WeakMap<AppContext, IssueSyncService>();

export function issueSyncService(ctx: AppContext): IssueSyncService {
  let service = services.get(ctx);
  if (!service) services.set(ctx, (service = new IssueSyncService(ctx)));
  return service;
}
