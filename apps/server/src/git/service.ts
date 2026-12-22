/**
 * Git side of the server (PLAN 6.5 step 7): the token a run needs, what happens to a card when its
 * pull request is opened, merged or closed, and the webhook secrets. Other modules get it with
 * `gitService(app.ctx)`.
 *
 * The state of a pull request is always read from the provider, never taken from a webhook body.
 */
import { browserEvidence } from './browser-evidence.ts';
import { randomBytes } from 'node:crypto';
import {
  createGithubProvider,
  createHostedProvider,
  parseBaseUrl,
  ProviderError,
  pullRequestUrl,
  rollupChecks,
  type GitProvider,
  type HostedProviderId,
  type RepoRef,
  type WebhookRequest,
} from '@werkbank/providers';
import type { Actor, Card, Project, ProjectRepo, RunResult } from '@werkbank/shared';
import { addComment, moveCard } from '../board/cards.ts';
import { apiCard, findCard } from '../board/common.ts';
import { newProjectRepo } from '../new-project/state.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { appSelection, githubAppProviderFetch, githubAppToken, isGithubApp } from './github-app.ts';
import { followRun, runActor } from '../runs/movement.ts';

const HOSTED: readonly string[] = ['github', 'gitea', 'gitlab'];
const isHosted = (id: string): id is HostedProviderId => HOSTED.includes(id);
export const webhookConnectionType = (provider: HostedProviderId) => `${provider}_webhook`;
export const webhookPath = (provider: HostedProviderId, id: string) =>
  `/api/webhooks/${provider}/${id}`;

export interface SyncFilter {
  repo?: RepoRef;
  provider?: HostedProviderId;
  /** Empty or missing: every open pull request of the repository. */
  numbers?: number[];
}

type ProviderFactory = (
  token: string,
  provider: HostedProviderId,
  baseUrl: string | undefined,
) => GitProvider;
type Log = (message: string) => void;

const GITHUB_PR_URL = /\/([^/]+)\/([^/]+)\/pull\/(\d+)$/;

const sameRepo = (a: RepoRef, b: RepoRef) =>
  a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();

export class GitService {
  #ctx: AppContext;
  #factory: ProviderFactory = (token, provider, baseUrl) =>
    createHostedProvider(provider, { token, baseUrl });
  #log: Log = () => {};
  #queue: Promise<unknown> = Promise.resolve();
  /** Passes that are queued but have not started; further requests join them. */
  #waiting = new Map<string, Promise<void>>();
  #merging = new Set<string>();
  /** Set by issue mirroring (PLAN 10.3); deliveries about issues go only there. */
  onIssueEvent: (repo: RepoRef) => void = () => {};
  #webhookSecrets = new Map<string, { updated_at: string; secret: string }>();

  constructor(ctx: AppContext) {
    this.#ctx = ctx;
  }

  setProviderFactory(factory: ProviderFactory): void {
    this.#factory = factory;
  }

  #webhookListeners: ((filters: SyncFilter[]) => void)[] = [];

  /** Told about every genuine webhook delivery (e.g. the cloud executor). */
  onWebhook(listener: (filters: SyncFilter[]) => void): void {
    this.#webhookListeners.push(listener);
  }

  setLog(log: Log): void {
    this.#log = log;
  }

  /**
   * Secrets for the assignment of a run on `repo`. `WERKBANK_GIT_*` is used by the runner only and
   * never reaches the agent (D-64).
   */
  runSecrets(repo: ProjectRepo, runId: string): Record<string, string> {
    if (repo.provider === 'local') return {};
    if (isGithubApp(this.#ctx, repo.connection_id))
      throw new AppError(
        409,
        'github-app.runner',
        'Dieser Ablauf ist für GitHub-App-Verbindungen nicht freigegeben.',
      );
    const connection = this.#connectionFor(repo);
    if (!connection) return {};
    const token = this.#ctx.connections.getSecret(connection.id, {
      actor: `agent:${runId}`,
      purpose: 'git.fetch',
    });
    return {
      WERKBANK_GIT_TOKEN: token,
      ...(connection.baseUrl ? { WERKBANK_GIT_BASE_URL: connection.baseUrl } : {}),
    };
  }

  /**
   * Called when a run succeeded: stores the pull request on the card, comments and moves the card
   * to review. Ignores results without a pull request of the card's repositories, and a pull
   * request the card already has (a rework, or a repeated report after the merge).
   */
  recordRunResult(cardId: string, runId: string, result: RunResult | null): void {
    const url = result?.pr_url;
    if (!url) return;
    const { card, project } = findCard(this.#ctx, cardId);
    // A replay of an older run must not take over a newer pull request or move the card.
    const latest = this.#ctx.repos.runs.listByCard(card.id).at(-1);
    if (latest && latest.id !== runId) return;
    const repos = this.#reposOf(card);
    const found = this.#matchPr(repos, url);
    if (!found || card.pr?.url === url) return;
    const { number } = found;
    if (found.repo.connection_id && isGithubApp(this.#ctx, found.repo.connection_id)) {
      if (
        pullRequestUrl('github', 'https://github.com', found.repo, number).toLowerCase() !==
        url.toLowerCase()
      )
        return;
      appSelection(this.#ctx, found.repo.connection_id, found.repo);
    }
    this.#store(project, card.id, { pr: { url, number, state: 'open', checks: 'none' } });
    this.#ctx.events.publish({
      type: 'git.pull_request_opened',
      project_id: project.id,
      data: { card_id: card.id, url, run_id: runId },
    });
    this.#comment(card.id, `Pull Request #${number} geöffnet: ${url}`);
    followRun(this.#ctx, card.id, runId, 'pr_opened');
  }

  /** The card's project's repositories, plus the one a "new project" card created. */
  #reposOf(card: Card): ProjectRepo[] {
    const repos = this.#ctx.repos.projectRepos.listByProject(card.project_id);
    const created = card.kind === 'new_project' && newProjectRepo(this.#ctx, card.id);
    return created ? [created, ...repos] : repos;
  }

  /** A provider with the token of a connection, for calls the server itself makes. */
  providerFor(connectionId: string, purpose: string): { provider: GitProvider; type: string } {
    const { type, config } = this.#ctx.repos.connections.get(connectionId) ?? {};
    if (!type || !isHosted(type)) throw notFound();
    const baseUrl = type === 'github' ? undefined : parseBaseUrl(config?.['base_url']);
    const token = this.#ctx.connections.getSecret(connectionId, { actor: 'system', purpose });
    return { provider: this.#factory(token, type, baseUrl), type };
  }

  /** The repository a pull request address belongs to. */
  #matchPr(repos: ProjectRepo[], url: string): { repo: ProjectRepo; number: number } | null {
    for (const repo of repos) {
      if (repo.provider === 'github') {
        const match = GITHUB_PR_URL.exec(url);
        if (match && sameRepo(repo, { owner: match[1]!, name: match[2]! })) {
          return { repo, number: Number(match[3]) };
        }
      } else if (isHosted(repo.provider)) {
        const baseUrl = this.#connectionFor(repo)?.baseUrl;
        const number = Number(/\/(\d+)$/.exec(url)?.[1]);
        if (!baseUrl || !number) continue;
        const expected = pullRequestUrl(repo.provider, baseUrl, repo, number);
        if (expected.toLowerCase() === url.toLowerCase()) return { repo, number };
      }
    }
    return null;
  }

  /** A preview is read-only. Revalidate the exact target and checks before the owner's merge. */
  async mergeCardPr(
    id: string,
    actor: string,
    confirmation?: {
      url: string;
      sha: string;
      base: string;
      checks: 'success' | 'none';
      method: 'merge' | 'squash' | 'rebase';
    },
    review?:
      | { action: 'read'; images?: boolean }
      | { action: 'comment'; sha: string; url: string; body: string },
  ) {
    const { card, project } = findCard(this.#ctx, id);
    const pr = card.pr;
    const match = pr && this.#matchPr(this.#reposOf(card), pr.url);
    const stale = () =>
      new AppError(
        409,
        'git.pr_changed',
        'PR geändert oder geschlossen. Bitte den Status aktualisieren.',
      );
    if (
      !pr ||
      pr.state !== 'open' ||
      card.archived ||
      project.archived ||
      !match ||
      match.repo.provider !== 'github' ||
      match.number !== pr.number ||
      pullRequestUrl('github', 'https://github.com', match.repo, pr.number).toLowerCase() !==
        pr.url.toLowerCase()
    )
      throw stale();
    const { repo } = match;
    const connection = this.#connectionFor(repo);
    if (!connection)
      throw new AppError(
        409,
        'git.no_connection',
        'Keine eindeutige GitHub-Verbindung für dieses Repository.',
      );
    if (this.#merging.has(pr.url))
      throw new AppError(409, 'git.merge_busy', 'Der Merge läuft bereits.');
    if (confirmation) this.#merging.add(pr.url);
    try {
      const purpose = review ? 'git.review' : confirmation ? 'git.merge' : 'git.pr_status';
      const managed = isGithubApp(this.#ctx, connection.id);
      const provider = managed
        ? await this.#appProvider(
            connection.id,
            repo,
            actor,
            purpose,
            review?.action === 'comment' ? 'review' : confirmation ? 'merge' : 'read',
          )
        : this.#factory(
            this.#ctx.connections.getSecret(connection.id, { actor, purpose }),
            'github',
            undefined,
          );
      const found = await provider.getPullRequest(repo, pr.number);
      if (
        found.state !== 'open' ||
        found.number !== pr.number ||
        found.url.toLowerCase() !== pr.url.toLowerCase() ||
        !found.head_sha
      )
        throw stale();
      const checks = rollupChecks(await provider.listChecks(repo, found.head_sha));
      // GitHub checks the expected head SHA atomically, but not the target branch.
      // Re-read the PR after the network round trip for checks and before writing.
      if (confirmation || review?.action === 'comment') {
        const latest = await provider.getPullRequest(repo, pr.number);
        if (
          latest.head_sha !== found.head_sha ||
          latest.base !== found.base ||
          latest.state !== 'open' ||
          latest.url !== found.url
        )
          throw stale();
      }
      const current = this.#ctx.repos.cards.get(card.id);
      if (!current || current.archived || current.pr?.url !== pr.url || current.pr.state !== 'open')
        throw stale();
      const activeProject = this.#ctx.repos.projects.get(project.id);
      if (!activeProject || activeProject.archived) throw stale();
      const requireChecks = activeProject.defaults.require_pr_checks !== false;
      const preview = {
        requireChecks,
        url: pr.url,
        sha: found.head_sha,
        base: found.base,
        head: found.head,
        title: found.title,
        checks,
      };
      if (review?.action === 'read') {
        if (!provider.pullFiles) throw stale();
        const files = await provider.pullFiles(repo, pr.number);
        const screenshots: Record<string, string> = {};
        if (review.images && provider.reviewImage) {
          await Promise.all(
            (['before', 'after'] as const).map(async (side) => {
              if (!files.some((f) => f.filename === '.runlane/' + side + '.png')) return;
              // A missing artifact must not block reading the patch or accepting a PR.
              const image = await provider.reviewImage!(repo, preview.sha, side).catch(() => null);
              if (image) screenshots[side] = image;
            }),
          );
        }
        const browserCheck = review.images
          ? await browserEvidence(
              this.#ctx.config.browserEvidenceDir,
              project.id,
              repo.id,
              pr.number,
              preview.sha,
            )
          : undefined;
        const latest = await provider.getPullRequest(repo, pr.number);
        if (
          latest.head_sha !== preview.sha ||
          latest.base !== preview.base ||
          latest.state !== 'open'
        )
          throw stale();
        return {
          ...preview,
          ...(browserCheck ? { browserCheck } : {}),
          ...(found.previewSize ? { previewSize: found.previewSize } : {}),
          ...(found.previewPath ? { previewPath: found.previewPath } : {}),
          ...(Object.keys(screenshots).length ? { screenshots } : {}),
          files: files.map((f) =>
            f.patch ? { ...f, patch: this.#ctx.redactor.redact(f.patch) } : f,
          ),
        };
      }
      if (review?.action === 'comment') {
        if (preview.sha !== review.sha || preview.url !== review.url) throw stale();
        if (managed) appSelection(this.#ctx, connection.id, repo);
        await provider.commentIssue(repo, pr.number, this.#ctx.redactor.redact(review.body));
        this.#ctx.repos.auditLog.create({
          actor,
          action: 'git.commented',
          target: card.id,
          details: { sha: preview.sha, number: pr.number },
        });
        return preview;
      }
      if (!confirmation) return preview;
      if (
        confirmation.url !== pr.url ||
        confirmation.base !== found.base ||
        confirmation.sha !== found.head_sha ||
        confirmation.checks !== checks ||
        !provider.mergePullRequest
      )
        throw stale();
      if (checks === 'none' && requireChecks)
        throw new AppError(409, 'git.checks_required', 'Erfolgreiche GitHub-Checks erforderlich.');
      if (managed) appSelection(this.#ctx, connection.id, repo);
      await provider.mergePullRequest(repo, pr.number, found.head_sha, confirmation.method);
      this.#ctx.repos.auditLog.create({
        actor,
        action: 'git.merged',
        target: card.id,
        details: { ...confirmation },
      });
      this.#applyPr(project, card, 'merged', checks);
      return preview;
    } catch (error) {
      if (isGithubApp(this.#ctx, connection.id)) appSelection(this.#ctx, connection.id, repo);
      if (error instanceof AppError) throw error;
      if (error instanceof ProviderError) {
        if (error.status === 409) throw stale();
        if (
          error.code === 'forbidden' ||
          error.code === 'unauthorized' ||
          error.code === 'not_found'
        )
          throw new AppError(
            403,
            'git.merge_access',
            'GitHub verweigert den Zugriff. Verbindung und Schreibrechte prüfen.',
          );
        if (error.code === 'rejected')
          throw new AppError(
            409,
            'git.merge_rejected',
            'GitHub lehnt den Merge ab. Prüfe Konflikte, Entwurfsstatus, Freigaben und Merge-Methode.',
          );
      }
      throw new AppError(
        502,
        'git.merge_unknown',
        'Keine Bestätigung von GitHub. Vor einem erneuten Versuch den PR-Status aktualisieren.',
      );
    } finally {
      if (confirmation) this.#merging.delete(pr.url);
    }
  }

  async #appProvider(
    connectionId: string,
    repo: RepoRef,
    actor: Actor,
    purpose: string,
    capability: 'read' | 'review' | 'merge',
  ) {
    const token = await githubAppToken(
      this.#ctx,
      connectionId,
      repo,
      { actor, purpose },
      capability,
    );
    return createGithubProvider({
      token,
      fetcher: githubAppProviderFetch(this.#ctx, connectionId, repo),
    });
  }

  /** Looks at open pull requests again; passes run one after the other. */
  sync(filter: SyncFilter = {}): Promise<void> {
    const key = JSON.stringify([
      filter.provider,
      filter.repo?.owner,
      filter.repo?.name,
      filter.numbers,
    ]);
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

  async #sync(filter: SyncFilter): Promise<void> {
    // One provider (and one audit entry for the token) per connection and pass (D-54).
    const providers = new Map<string, GitProvider>();
    const limited = new Set<string>();
    for (const project of this.#ctx.repos.projects.list()) {
      if (project.archived) continue;
      for (const card of this.#ctx.repos.cards.listByProject(project.id)) {
        if (card.pr?.state !== 'open') continue;
        const repo = this.#matchPr(this.#reposOf(card), card.pr.url)?.repo;
        if (!repo || !isHosted(repo.provider)) continue;
        if (filter.provider && repo.provider !== filter.provider) continue;
        if (filter.repo && !sameRepo(repo, filter.repo)) continue;
        if (filter.numbers?.length && !filter.numbers.includes(card.pr.number)) continue;
        try {
          const connection = this.#connectionFor(repo);
          if (!connection || limited.has(connection.id)) continue;
          const managed = isGithubApp(this.#ctx, connection.id);
          let provider = managed
            ? await this.#appProvider(connection.id, repo, 'system', 'git.pr_status', 'read')
            : providers.get(connection.id);
          if (!provider) {
            const token = this.#ctx.connections.getSecret(connection.id, {
              actor: 'system',
              purpose: 'git.pr_status',
            });
            provider = this.#factory(token, repo.provider, connection.baseUrl);
            providers.set(connection.id, provider);
          }
          await this.#refresh(provider, repo, project, card);
        } catch (error) {
          this.#log(
            `PR-Status von ${repo.owner}/${repo.name}#${card.pr.number}: ${(error as Error).message}`,
          );
          if (error instanceof ProviderError && error.code === 'rate_limited') {
            // Only this host is throttled; the others are still looked at.
            limited.add(this.#connectionFor(repo)!.id);
          }
        }
      }
    }
  }

  async #refresh(
    provider: GitProvider,
    repo: ProjectRepo,
    project: Project,
    card: Card,
  ): Promise<void> {
    const found = await provider.getPullRequest(repo, card.pr!.number);
    const checks =
      found.state === 'open'
        ? rollupChecks(await provider.listChecks(repo, found.head_sha))
        : card.pr!.checks;
    this.#applyPr(project, card, found.state, checks);
  }

  #applyPr(
    project: Project,
    card: Card,
    state: NonNullable<Card['pr']>['state'],
    checks: NonNullable<Card['pr']>['checks'],
  ) {
    // The card may have changed while we were waiting.
    const current = this.#ctx.repos.cards.get(card.id);
    if (current?.pr?.state !== 'open' || current.pr.url !== card.pr!.url) return;
    if (current.pr.state === state && current.pr.checks === checks) return;
    this.#store(project, card.id, { pr: { ...current.pr, state, checks } });
    if (current.archived) return;
    if (state === 'merged') {
      this.#comment(card.id, `Pull Request #${current.pr.number} wurde gemergt.`);
      followRun(this.#ctx, card.id, this.#lastRun(card.id), 'done');
    } else if (state === 'closed') {
      this.#comment(card.id, `Pull Request #${current.pr.number} wurde ohne Merge geschlossen.`);
      this.#backToTodo(project, card.id);
    }
  }

  /** `branch` and `pr` are not editable through the card service, so they are written here. */
  #store(project: Project, cardId: string, patch: Partial<Pick<Card, 'branch' | 'pr'>>): void {
    const card = this.#ctx.repos.cards.update(cardId, patch)!;
    const actor: Actor = 'system';
    this.#ctx.events.publish({
      type: 'card.updated',
      project_id: project.id,
      data: { card: apiCard(project, card), actor },
    });
  }

  #comment(cardId: string, body: string): void {
    addComment(this.#ctx, cardId, { body, kind: 'comment' }, 'system');
  }

  /** Moves made in the name of the card's run do not set off column triggers again. */
  #lastRun(cardId: string): string {
    return this.#ctx.repos.runs.listByCard(cardId).at(-1)?.id ?? 'pull-request';
  }

  /** A pull request closed without merge (PLAN 6.5 step 7). */
  #backToTodo(project: Project, cardId: string): void {
    const card = this.#ctx.repos.cards.get(cardId)!;
    const column = this.#ctx.repos.columns.listByProject(project.id).find((c) => c.role === 'todo');
    if (!column || column.id === card.column_id) return;
    moveCard(this.#ctx, cardId, { column_id: column.id }, runActor(this.#lastRun(cardId)));
  }

  /**
   * The repository's connection, or the only one of its provider. A connection of another type is
   * never used: its token would go to the wrong server.
   */
  #connectionFor(repo: ProjectRepo): { id: string; baseUrl: string | undefined } | null {
    if (!isHosted(repo.provider)) return null;
    const { connections } = this.#ctx.repos;
    const all = repo.connection_id ? [] : connections.listByType(repo.provider);
    const connection = repo.connection_id
      ? connections.get(repo.connection_id)
      : all.length === 1
        ? all[0]
        : undefined;
    if (
      connection?.type !== repo.provider &&
      !(repo.provider === 'github' && connection?.type === 'github_app')
    )
      return null;
    if (repo.provider === 'github') return { id: connection.id, baseUrl: undefined };
    try {
      return { id: connection.id, baseUrl: parseBaseUrl(connection.config['base_url']) };
    } catch {
      return null;
    }
  }

  /**
   * Creates (or renews) the webhook secret of a Git connection. It is kept in the vault like any
   * other secret and shown this one time. GitLab may instead bring its own signing token.
   */
  createWebhook(
    connectionId: string,
    actor: Actor,
    signingToken?: string,
  ): { path: string; secret: string } {
    const { connections, repos } = this.#ctx;
    const { type } = connections.get(connectionId);
    if (!isHosted(type) || (signingToken !== undefined && type !== 'gitlab')) {
      throw new AppError(400, 'git.no_webhook', 'Für diese Verbindung gibt es keinen Webhook.');
    }
    const secret = signingToken ?? randomBytes(32).toString('hex');
    this.#ctx.redactor.addSecret(secret);
    const webhookType = webhookConnectionType(type);
    const existing = repos.connections
      .listByType(webhookType)
      .find((c) => c.config['connection_id'] === connectionId);
    let id = existing?.id;
    if (id) connections.update(id, { secret }, actor);
    else {
      const name = `Webhook: ${connections.get(connectionId).name}`.slice(0, 100);
      const config = { connection_id: connectionId };
      id = connections.create({ type: webhookType, name, config, secret }, actor).id;
    }
    this.#webhookSecrets.delete(id);
    return { path: webhookPath(type, id), secret };
  }

  /** Verifies a delivery and returns what to look at again. Throws if it is not genuine. */
  webhook(provider: string, id: string, request: WebhookRequest): SyncFilter[] {
    const connection = this.#ctx.repos.connections.get(id);
    if (!isHosted(provider) || connection?.type !== webhookConnectionType(provider)) {
      throw notFound();
    }
    let cached = this.#webhookSecrets.get(id);
    // Unauthenticated requests must not fill the audit log: read the secret once.
    if (cached?.updated_at !== connection.updated_at) {
      const secret = this.#ctx.connections.getSecret(id, {
        actor: 'system',
        purpose: 'webhook.verify',
      });
      cached = { updated_at: connection.updated_at, secret };
      this.#webhookSecrets.set(id, cached);
    }
    // Only for checking the delivery; it never sends a request, so the address is a placeholder.
    const host = createHostedProvider(provider, {
      token: '',
      baseUrl: 'https://webhook.invalid',
      webhookSecret: cached.secret,
    });
    if (!host.verifyWebhook(request)) {
      throw new AppError(401, 'git.bad_signature', 'Die Signatur des Webhooks stimmt nicht.');
    }
    const events = host.parseWebhook(request);
    for (const event of events) if (event.type === 'issues') this.onIssueEvent(event.repo);
    const filters = events
      .filter((event) => event.type !== 'issues')
      .map(({ repo, numbers }) => ({ provider, repo, numbers }));
    for (const listener of this.#webhookListeners) listener(filters);
    return filters;
  }
}

const services = new WeakMap<AppContext, GitService>();

export function gitService(ctx: AppContext): GitService {
  let service = services.get(ctx);
  if (!service) services.set(ctx, (service = new GitService(ctx)));
  return service;
}
