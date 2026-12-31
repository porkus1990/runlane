/**
 * Git side of the server (PLAN 6.5 step 7): the token a run needs, what happens to a card when its
 * pull request is opened, merged or closed, and the webhook secrets. Other modules get it with
 * `gitService(app.ctx)`.
 *
 * The state of a pull request is always read from the provider, never taken from a webhook body.
 */
import { browserEvidence } from './browser-evidence.ts';
import { gitSecrets } from '@runlane/runner-core';
import { assertFourEyes } from '../approvals/four-eyes.ts';
import type { ErrLog } from '../log.ts';
import { randomBytes } from 'node:crypto';
import {
  createGithubProvider,
  createHostedProvider,
  parseBaseUrl,
  ProviderError,
  pullRequestUrl,
  rollupChecks,
  type CheckInfo,
  type GitProvider,
  type HostedProviderId,
  type RepoRef,
  type WebhookRequest,
} from '@runlane/providers';
import type { Actor, Card, Project, ProjectRepo, Run, RunResult } from '@runlane/shared';
import type { AutomationPolicy } from '@runlane/shared/automation';
import { MERGE_FAILED, openPullSteps, PULL_SETTLED } from '../automation/hands-free.ts';
import { allowsClosure, getPolicy, guard, isManaged } from '../automation/store.ts';
import { noteOwner, ownedCard } from '../automation/owner.ts';
import { collectEvidence, evidenceFor, saveEvidence } from '../automation/quality-evidence.ts';
import { protectedProvider } from './protected.ts';
import { followMove } from './moved.ts';
import { moveCard } from '../board/cards.ts';
import { addSystemComment } from '../board/system-comments.ts';
import { apiCard, findCard } from '../board/common.ts';
import { newProjectRepo } from '../new-project/state.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { appSelection, githubAppProviderFetch, githubAppToken, isGithubApp } from './github-app.ts';
import { followRun, runActor } from '../runs/movement.ts';
import { mayRelease, readKeyScope, type KeyCaller } from '../runs/key-scope.ts';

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
type Log = ErrLog;

/** How often the host is asked whether a repository still lives at its address. */
const MOVE_CHECK_MS = 10 * 60_000;

const GITHUB_PR_URL = /\/([^/]+)\/([^/]+)\/pull\/(\d+)$/;

const sameRepo = (a: RepoRef, b: RepoRef) =>
  a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();

export class GitService {
  #ctx: AppContext;
  #factory: ProviderFactory = (token, provider, baseUrl) =>
    createHostedProvider(provider, { token, baseUrl });
  #log: Log = () => {};
  /** When a repository was last looked up, by its id. */
  #looked = new Map<string, number>();
  #queue: Promise<unknown> = Promise.resolve();
  /** Passes that are queued but have not started; further requests join them. */
  #waiting = new Map<string, Promise<void>>();
  #merging = new Set<string>();
  /** Set by issue mirroring (PLAN 10.3); deliveries about issues go only there. */
  onIssueEvent: (repo: RepoRef) => void = () => {};
  /** Red checks on a card's open pull request (P4-4). */
  onCiFailure: (cardId: string, head: string, failed: CheckInfo[]) => void = () => {};
  /** The host refused an automatic merge; `true` if the agent takes over the target branch. */
  onConflict: (cardId: string, runId: string, base: string) => boolean = () => false;
  #webhookSecrets = new Map<string, { updated_at: string; secret: string }>();
  /**
   * Replay protection for GitHub: delivery ids already seen, newest last. In memory is enough
   * (a restart only reopens the window for a replay of a still valid signature, which at worst
   * triggers one extra reconciliation; the state is always fetched again). Bounded by count
   * and age.
   */
  #deliveries = new Map<string, number>();
  /** Webhook-triggered passes per connection: at most one per `webhookThrottleMs`. */
  #throttle = new Map<
    string,
    {
      last: number;
      timer?: NodeJS.Timeout;
      issues: Map<string, RepoRef>;
      filters: Map<string, SyncFilter>;
    }
  >();
  webhookThrottleMs = 10_000;
  /** Called with what was held back once the window ends. Set by the git module. */
  onWebhookSync: (filters: SyncFilter[]) => void = () => {};
  now: () => number = () => Date.now();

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
   * Secrets for the assignment of a run on `repo`. `RUNLANE_GIT_*` (and the old `WERKBANK_GIT_*`) is used by the runner only and
   * never reaches the agent (D-64).
   */
  runSecrets(
    repo: ProjectRepo,
    runId: string,
    caller?: KeyCaller,
    released?: (connectionId: string) => void,
  ): Record<string, string> {
    if (repo.provider === 'local') return {};
    if (isGithubApp(this.#ctx, repo.connection_id))
      throw new AppError(
        409,
        'github-app.runner',
        'Dieser Ablauf ist für GitHub-App-Verbindungen nicht freigegeben.',
      );
    const connection = this.#connectionFor(repo);
    if (!connection) return {};
    // A token limited to projects (HW-3) goes to a runner bound to the project only; without a
    // setting it keeps going to every runner, as before.
    const scope = readKeyScope(this.#ctx.repos.connections.get(connection.id)?.config ?? {});
    if (caller && !mayRelease(scope, caller, () => true)) return {};
    const token = this.#ctx.connections.getSecret(connection.id, {
      actor: `agent:${runId}`,
      purpose: 'git.fetch',
    });
    released?.(connection.id);
    return gitSecrets(token, connection.baseUrl ?? undefined);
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
    // An automatic rework that follows at once has none of its own yet and keeps this one.
    const runs = this.#ctx.repos.runs.listByCard(card.id);
    const at = runs.findIndex((r) => r.id === runId);
    const later = at < 0 ? runs.slice(-1) : runs.slice(at + 1);
    if (later.length && (at < 0 || card.pr || later.some((r) => r.result?.pr_url))) return;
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
    addSystemComment(this.#ctx, card.id, 'pr.opened', { number, url });
    // An unfinished task keeps waiting for a person, and a later run decides about the column.
    if (!later.length && result.completed !== false)
      followRun(this.#ctx, card.id, runId, 'pr_opened');
  }

  /** Pull requests of finished runs that never made it onto their card, e.g. after a crash. */
  adoptMissed(): void {
    for (const run of this.#ctx.repos.runs.listByStatus(['succeeded', 'failed'])) {
      if (!run.result?.pr_url) continue;
      const card = this.#ctx.repos.cards.get(run.card_id);
      if (!card || card.archived || card.pr) continue;
      if (this.#ctx.repos.columns.get(card.column_id)?.role === 'done') continue;
      this.recordRunResult(card.id, run.id, run.result);
    }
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
  /** The latest run made exactly this commit and its tests were green. */
  testedByRun(cardId: string, sha: string): boolean {
    const result = this.#ctx.repos.runs.listByCard(cardId).at(-1)?.result;
    return result?.revision === sha && result.tests?.passed === true;
  }

  async mergeCardPr(
    id: string,
    actor: string,
    confirmation?: {
      url: string;
      sha: string;
      base: string;
      checks: 'success' | 'none' | 'not_run';
      /** Given: the reviewed result is accepted with the merge. */
      acceptance?: string | undefined;
      method: 'merge' | 'squash' | 'rebase';
      /** The owner merges although neither GitHub nor the agent has green tests. */
      unchecked?: true | undefined;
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
    if (confirmation) {
      // HS-12: with four eyes the person who started the run does not merge its result.
      const last = this.#ctx.repos.runs.listByCard(card.id).at(-1);
      const four = assertFourEyes(this.#ctx, project, last, actor);
      if (four.selfApproved) {
        this.#ctx.repos.auditLog.create({
          actor,
          action: 'approval.self_approved_no_peer',
          target: card.id,
          details: { merge: true, started_by: four.starters },
        });
      }
      this.#merging.add(pr.url);
    }
    let base: string | undefined;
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
      base = found.base;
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
        tested: this.testedByRun(card.id, found.head_sha),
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
      const missing = this.#ctx.repos.runs.listByCard(card.id).at(-1)?.result?.missing;
      if (!confirmation) return { ...preview, ...(missing ? { missing } : {}) };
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
      // GitHub never started the checks: the green tests of the run for this commit take their place.
      if (checks === 'not_run' && !preview.tested && !confirmation.unchecked)
        throw new AppError(409, 'git.checks_required', 'Erfolgreiche GitHub-Checks erforderlich.');
      if (confirmation.acceptance !== undefined && confirmation.acceptance !== current.acceptance)
        throw stale();
      if (managed) appSelection(this.#ctx, connection.id, repo);
      await provider.mergePullRequest(repo, pr.number, found.head_sha, confirmation.method);
      this.#ctx.repos.auditLog.create({
        actor,
        action: 'git.merged',
        target: card.id,
        details: { ...confirmation },
      });
      {
        // Merging is accepting, also with the plain button.
        const { sha, base, acceptance = current.acceptance } = confirmation;
        this.#ctx.repos.cardEvents.create({
          card_id: card.id,
          actor,
          type: 'accepted',
          payload: { sha, number: pr.number, base, checks, acceptance, merged: true },
        });
      }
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
        if (error.code === 'rejected' && confirmation && this.#resolveConflict(card, actor, base))
          throw new AppError(
            409,
            'git.merge_rework',
            'Der Merge geht so nicht. Der Agent bringt den Branch auf den Stand des Ziels.',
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

  /** After the owner clicked "merge": the agent takes over the target branch. */
  #resolveConflict(card: Card, actor: Actor, base: string | undefined): boolean {
    const run = this.#ctx.repos.runs.listByCard(card.id).at(-1);
    if (!run || !base || !ownedCard(this.#ctx, card)) return false;
    noteOwner(this.#ctx, card.id, actor, 'merge');
    return this.onConflict(card.id, run.id, base);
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

  /** Deliberately separate from the owner endpoint. The adapter MUST enforce the
   * exact base branch, base revision, head and protection rules in one operation. */
  async mergeByPolicy(card: Card, run: Run, policy: AutomationPolicy, allowed: () => boolean) {
    const pr = card.pr;
    if (
      !pr ||
      pr.state !== 'open' ||
      this.#merging.has(pr.url) ||
      !isManaged(this.#ctx, card.id) ||
      !allowed()
    )
      return;
    const repo = this.#matchPr(this.#reposOf(card), pr.url)?.repo;
    const expected = evidenceFor(this.#ctx, card, run, policy);
    if (
      !repo ||
      repo.id !== policy.repo_id ||
      repo.provider !== 'github' ||
      !expected?.protectedMerge ||
      !expected.scope
    )
      return;
    const conn = this.#connectionFor(repo);
    if (!conn) return;
    const connection = this.#ctx.repos.connections.get(conn.id);
    if (!connection) return;
    this.#merging.add(pr.url);
    try {
      const managed = isGithubApp(this.#ctx, conn.id);
      const regular = managed
        ? await this.#appProvider(conn.id, repo, 'system', 'git.automation', 'read')
        : this.#factory(
            this.#ctx.connections.getSecret(conn.id, {
              actor: 'system',
              purpose: 'git.automation',
            }),
            'github',
            undefined,
          );
      const provider = protectedProvider(this.#ctx.config, repo, regular);
      if (!provider.mergeProtected) return;
      const proof = await collectEvidence(this.#ctx, provider, repo, card, run, policy);
      saveEvidence(this.#ctx, card, proof);
      if (
        !proof ||
        proof.state !== 'open' ||
        proof.baseSha !== expected.baseSha ||
        !proof.protectedMerge ||
        !proof.scope ||
        !proof.checks.length ||
        this.#ctx.repos.connections.get(conn.id)?.updated_at !== connection.updated_at ||
        this.#connectionFor(repo)?.id !== conn.id ||
        !allowed()
      )
        return;
      if (managed) appSelection(this.#ctx, conn.id, repo);
      try {
        await provider.mergeProtected(repo, pr.number, {
          sha: proof.head,
          base: proof.base,
          baseSha: proof.baseSha,
        });
      } catch {
        // A timeout might mean the merge succeeded. Only the read below can confirm it.
      }
      const receipt = await collectEvidence(this.#ctx, provider, repo, card, run, policy);
      saveEvidence(this.#ctx, card, receipt);
      if (receipt?.state === 'closed') {
        const project = this.#ctx.repos.projects.get(card.project_id);
        if (project) this.#applyPr(project, card, 'closed', card.pr!.checks);
        return;
      }
      if (receipt?.state !== 'merged' || !receipt.mergedSha) return;
      this.#ctx.repos.auditLog.create({
        action: 'git.automation_merged',
        target: card.id,
        actor: 'system',
        details: {
          number: pr.number,
          sha: proof.head,
          merged: receipt.mergedSha,
          base: proof.base,
          run_id: run.id,
        },
      });
      const project = this.#ctx.repos.projects.get(card.project_id);
      if (project) this.#applyPr(project, card, 'merged', 'success');
    } finally {
      this.#merging.delete(pr.url);
    }
  }

  /**
   * The owner's rule "merge without me" (`hands-free.ts`): the pull request of a code card, or those
   * another card asks to merge or close. Everything is read from the host right before the write;
   * a failed attempt is noted on the card and repeated later.
   */
  async mergeHandsFree(card: Card, run: Run, policy: AutomationPolicy, allowed: () => boolean) {
    const { cardEvents, auditLog, projects, projectRepos } = this.#ctx.repos;
    const project = projects.get(card.project_id);
    if (!project) return;
    const fail = (reason: string, number: number) =>
      void cardEvents.create({
        card_id: card.id,
        actor: 'system',
        type: MERGE_FAILED,
        payload: { run_id: run.id, number, reason },
      });
    const open = card.kind === 'code' ? [] : openPullSteps(this.#ctx, card, run);
    // Pull requests the card was about come first, then the one its own work opened.
    const own = !open.length && card.pr?.state === 'open' ? card.pr : null;
    const repos = projectRepos.listByProject(project.id).filter((r) => r.provider === 'github');
    const steps = own ? [{ number: own.number, action: 'merge' as const }] : open;
    for (const step of steps) {
      const { number, action } = step;
      const wanted = 'repo' in step ? step.repo?.toLowerCase() : undefined;
      const repo = own
        ? this.#matchPr(this.#reposOf(card), own.url)?.repo
        : wanted
          ? repos.find((r) => `${r.owner}/${r.name}`.toLowerCase() === wanted)
          : repos.length === 1
            ? repos[0]
            : undefined;
      const conn = repo && this.#connectionFor(repo);
      if (!repo || !conn || repo.provider !== 'github') return fail('repository', number);
      const key = own?.url ?? `https://github.com/${repo.owner}/${repo.name}/pull/${number}`;
      if (this.#merging.has(key) || !allowed()) return;
      this.#merging.add(key);
      try {
        const managed = isGithubApp(this.#ctx, conn.id);
        const provider = managed
          ? await this.#appProvider(conn.id, repo, 'system', 'git.automation', 'merge')
          : this.#factory(
              this.#ctx.connections.getSecret(conn.id, {
                actor: 'system',
                purpose: 'git.automation',
              }),
              'github',
              undefined,
            );
        const found = await provider.getPullRequest(repo, number);
        const settled = () =>
          own
            ? undefined
            : cardEvents.create({
                card_id: card.id,
                actor: 'system',
                type: PULL_SETTLED,
                payload: {
                  run_id: run.id,
                  number,
                  action,
                  repo: ('repo' in step && step.repo) || null,
                },
              });
        if (found.state !== 'open') {
          // Someone was faster. A pull request to merge that was closed instead is not done.
          if (own) this.#applyPr(project, card, found.state, own.checks);
          else if (action === 'close' || found.state === 'merged') settled();
          else return fail('pr_changed', number);
          continue;
        }
        if (action === 'merge') {
          if (found.base !== policy.branch || found.fork || found.draft)
            return fail('pr_changed', number);
          if (own && found.head_sha !== run.result?.revision) return fail('pr_changed', number);
          const list = await provider.listChecks(repo, found.head_sha);
          const checks = rollupChecks(list);
          // The tests of the agent decide; checks that still run hold up nothing.
          if (checks === 'failure') {
            if (own) {
              this.#applyPr(project, card, 'open', checks);
              this.onCiFailure(
                card.id,
                found.head_sha,
                list.filter((c) => c.state === 'failure'),
              );
            } else fail('checks_failed', number);
            return;
          }
          if (!provider.mergePullRequest) return fail('merge_forbidden', number);
          if (!allowed()) return;
          if (managed) appSelection(this.#ctx, conn.id, repo);
          try {
            await provider.mergePullRequest(repo, number, found.head_sha, 'merge');
          } catch (error) {
            // A lost answer: only the state on the host tells whether it was merged.
            const after = await provider.getPullRequest(repo, number);
            if (after.state !== 'merged') {
              const rejected = error instanceof ProviderError && error.code === 'rejected';
              // A protected branch insists on the checks: only then they are waited for. A
              // branch that does not merge at all is the agent's to mend, whatever the checks say.
              if (checks === 'pending' && !after.conflicting) return fail('checks_pending', number);
              if (own && rejected && this.onConflict(card.id, run.id, found.base)) return;
              if (!(error instanceof ProviderError)) throw error;
              return fail(rejected ? 'merge_conflict' : 'merge_forbidden', number);
            }
          }
          auditLog.create({
            action: 'git.automation_merged',
            target: card.id,
            actor: 'system',
            details: { number, sha: found.head_sha, base: found.base, checks, run_id: run.id },
          });
          if (own) this.#applyPr(project, card, 'merged', checks);
        } else {
          if (!allowed()) return;
          if (managed) appSelection(this.#ctx, conn.id, repo);
          await provider.updatePullRequest(repo, number, { state: 'closed' });
          auditLog.create({
            action: 'git.automation_closed',
            target: card.id,
            actor: 'system',
            details: { number, run_id: run.id },
          });
        }
        settled();
      } catch (error) {
        this.#log(`Merge von ${repo.owner}/${repo.name}#${number}`, error);
        const denied =
          error instanceof ProviderError && ['forbidden', 'unauthorized'].includes(error.code);
        return fail(denied ? 'merge_forbidden' : 'merge_unverified', number);
      } finally {
        this.#merging.delete(key);
      }
    }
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

  /** Renamed or moved repositories are stored under their new address (see `moved.ts`). */
  async #followMoves(providers: Map<string, GitProvider>): Promise<void> {
    for (const project of this.#ctx.repos.projects.list()) {
      if (project.archived) continue;
      for (const repo of this.#ctx.repos.projectRepos.listByProject(project.id)) {
        if (repo.provider !== 'github') continue;
        if (Date.now() - (this.#looked.get(repo.id) ?? 0) < MOVE_CHECK_MS) continue;
        this.#looked.set(repo.id, Date.now());
        try {
          const connection = this.#connectionFor(repo);
          // A GitHub App is installed per owner: there the owner has to choose it anew.
          if (!connection || isGithubApp(this.#ctx, connection.id)) continue;
          let provider = providers.get(connection.id);
          if (!provider) {
            const token = this.#ctx.connections.getSecret(connection.id, {
              actor: 'system',
              purpose: 'git.pr_status',
            });
            provider = this.#factory(token, 'github', connection.baseUrl);
            providers.set(connection.id, provider);
          }
          followMove(this.#ctx, repo, await provider.getRepo(repo.owner, repo.name));
        } catch (error) {
          this.#log(`Adresse von ${repo.owner}/${repo.name}`, error);
        }
      }
    }
  }

  async #sync(filter: SyncFilter): Promise<void> {
    // One provider (and one audit entry for the token) per connection and pass (D-54).
    const providers = new Map<string, GitProvider>();
    const limited = new Set<string>();
    if (!Object.keys(filter).length) await this.#followMoves(providers);
    for (const project of this.#ctx.repos.projects.list()) {
      if (project.archived) continue;
      for (const card of this.#ctx.repos.cards.listByProject(project.id)) {
        if (card.pr?.state !== 'open') {
          // A manual merge may precede the next webhook. A targeted webhook may also
          // signal a reopened PR. Never resurrect it solely from a webhook payload.
          if (!card.pr || !isManaged(this.#ctx, card.id)) continue;
          if (card.pr.state === 'closed' && !filter.numbers?.includes(card.pr.number)) continue;
          const last = this.#ctx.repos.runs.listByCard(card.id).at(-1);
          if (!last) continue;
          const policy = getPolicy(this.#ctx, project.id);
          const proof = evidenceFor(this.#ctx, card, last, policy);
          if (proof?.mergedSha) continue;
        }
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
          this.#log(`PR-Status von ${repo.owner}/${repo.name}#${card.pr.number}`, error);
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
    if (card.pr!.state === 'closed') {
      const run = this.#ctx.repos.runs.listByCard(card.id).at(-1);
      if (
        found.state === 'closed' ||
        !isManaged(this.#ctx, card.id) ||
        !run?.result?.revision ||
        run.result.revision !== found.head_sha ||
        found.base !== getPolicy(this.#ctx, project.id).branch ||
        found.number !== card.pr!.number ||
        found.url !== card.pr!.url
      )
        return;
    }
    const list =
      found.state === 'open' ? await provider.listChecks(repo, found.head_sha) : undefined;
    const checks = list ? rollupChecks(list) : card.pr!.checks;
    if (isManaged(this.#ctx, card.id)) {
      const run = this.#ctx.repos.runs.listByCard(card.id).at(-1);
      if (run?.status === 'succeeded') {
        const policy = getPolicy(this.#ctx, project.id);
        const ready = checks === 'success' || found.state === 'merged';
        const order = this.#ctx.repos.automation.byCard(card.id);
        const inspection =
          policy.mode === 'auto' &&
          policy.goal !== 'pr' &&
          order &&
          order.intent.run_id === run.id &&
          !guard(this.#ctx, order, card, policy)
            ? protectedProvider(this.#ctx.config, repo, provider)
            : provider;
        const proof =
          ready && found.state !== 'closed'
            ? await collectEvidence(this.#ctx, inspection, repo, card, run, policy).catch(
                () => null,
              )
            : null;
        if (ready) saveEvidence(this.#ctx, card, proof);
      }
    }
    this.#applyPr(project, card, found.state, checks);
    if (list && checks === 'failure' && found.head_sha)
      this.onCiFailure(
        card.id,
        found.head_sha,
        list.filter((c) => c.state === 'failure'),
      );
  }

  #applyPr(
    project: Project,
    card: Card,
    state: NonNullable<Card['pr']>['state'],
    checks: NonNullable<Card['pr']>['checks'],
  ) {
    // The card may have changed while we were waiting.
    const current = this.#ctx.repos.cards.get(card.id);
    if (
      !current?.pr ||
      current.pr.url !== card.pr!.url ||
      current.pr.state !== card.pr!.state ||
      (current.pr.state !== 'open' &&
        !(current.pr.state === 'closed' && isManaged(this.#ctx, current.id)))
    )
      return;
    if (current.pr.state === state && current.pr.checks === checks) return;
    this.#store(project, card.id, { pr: { ...current.pr, state, checks } });
    if (current.archived) return;
    if (state === 'merged') {
      addSystemComment(this.#ctx, card.id, 'pr.merged', { number: current.pr.number });
      if (allowsClosure(this.#ctx, card.id))
        followRun(this.#ctx, card.id, this.#lastRun(card.id), 'done');
      else {
        // The automation closes the card itself; without this it would look only seconds later.
        const { automation } = this.#ctx.repos;
        const order = automation.byCard(card.id);
        if (order) automation.update(order.id, { due: new Date().toISOString() });
      }
    } else if (state === 'closed') {
      addSystemComment(this.#ctx, card.id, 'pr.closed', { number: current.pr.number });
      // With a standing order the owner decides what happens next; the card stays.
      const order = ownedCard(this.#ctx, card);
      if (!order) this.#backToTodo(project, card.id);
      else this.#ctx.repos.automation.update(order.id, { due: new Date().toISOString() });
    } else if (current.pr.state === 'closed' && state === 'open')
      followRun(this.#ctx, card.id, this.#lastRun(card.id), 'pr_opened');
  }

  /**
   * Puts an existing pull request on a code card. Only the host says where it belongs: the card's
   * repository, the target branch of the project, no copy of the repository.
   */
  async linkNamed(
    cardId: string,
    runId: string,
    number: number,
    named: string | undefined,
    base: string,
  ): Promise<boolean> {
    const { card, project } = findCard(this.#ctx, cardId);
    const repos = this.#reposOf(card);
    const wanted = card.agent_config.repo_id;
    const repo = named
      ? repos.find((r) => `${r.owner}/${r.name}`.toLowerCase() === named.toLowerCase())
      : (repos.find((r) => r.id === wanted) ?? (repos.length === 1 ? repos[0] : undefined));
    const connection = repo && this.#connectionFor(repo);
    if (!repo || !connection || !isHosted(repo.provider) || (wanted && repo.id !== wanted))
      return false;
    const provider = isGithubApp(this.#ctx, connection.id)
      ? await this.#appProvider(connection.id, repo, 'system', 'git.automation', 'read')
      : this.providerFor(connection.id, 'git.automation').provider;
    const found = await provider.getPullRequest(repo, number);
    const run = this.#ctx.repos.runs.get(runId);
    const current = this.#ctx.repos.cards.get(cardId);
    if (!run?.result || !current || current.archived || current.pr) return false;
    if (found.state === 'closed' || found.base !== base || found.fork) return false;
    const list = await provider.listChecks(repo, found.head_sha);
    this.#ctx.repos.runs.update(run.id, { result: { ...run.result, revision: found.head_sha } });
    this.#store(project, card.id, {
      branch: found.head,
      pr: { url: found.url, number, state: found.state, checks: rollupChecks(list) },
    });
    addSystemComment(this.#ctx, card.id, 'pr.opened', { number, url: found.url });
    return true;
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
  webhook(
    provider: string,
    id: string,
    request: WebhookRequest,
  ): { filters: SyncFilter[]; coalesced: boolean } {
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
    // Only genuine deliveries are remembered, so nobody can fill the cache without the secret.
    if (provider === 'github' && this.#seenDelivery(request))
      return { filters: [], coalesced: false };
    const events = host.parseWebhook(request);
    const issues = new Map<string, RepoRef>();
    const filters = new Map<string, SyncFilter>();
    for (const event of events) {
      if (event.type === 'issues') issues.set(`${event.repo.owner}/${event.repo.name}`, event.repo);
      else {
        const filter = { provider, repo: event.repo, numbers: event.numbers };
        filters.set(JSON.stringify(filter), filter);
      }
    }
    return this.#throttled(id, issues, filters);
  }

  /** `true` if this delivery id was already handled (GitHub resends on request and on timeout). */
  #seenDelivery(request: WebhookRequest): boolean {
    const raw = request.headers['x-github-delivery'];
    const delivery = (Array.isArray(raw) ? raw[0] : raw)?.slice(0, 100);
    if (!delivery) return false;
    const now = this.now();
    for (const [key, at] of this.#deliveries) {
      if (now - at <= DELIVERY_TTL_MS && this.#deliveries.size < DELIVERY_MAX) break;
      this.#deliveries.delete(key);
    }
    if (this.#deliveries.has(delivery)) return true;
    this.#deliveries.set(delivery, now);
    return false;
  }

  /**
   * The first delivery in a window triggers at once; the rest of the window is merged into one
   * pass that runs when the window ends (`coalesced`).
   */
  #throttled(
    connection: string,
    issues: Map<string, RepoRef>,
    filters: Map<string, SyncFilter>,
  ): { filters: SyncFilter[]; coalesced: boolean } {
    let state = this.#throttle.get(connection);
    if (!state) {
      state = { last: -Infinity, issues: new Map(), filters: new Map() };
      this.#throttle.set(connection, state);
    }
    const now = this.now();
    if (!state.timer && now - state.last >= this.webhookThrottleMs) {
      state.last = now;
      this.#dispatch([...issues.values()], [...filters.values()]);
      return { filters: [...filters.values()], coalesced: false };
    }
    for (const [key, repo] of issues) state.issues.set(key, repo);
    for (const [key, filter] of filters) state.filters.set(key, filter);
    if (!state.timer) {
      const held = state;
      held.timer = setTimeout(
        () => {
          held.timer = undefined;
          held.last = this.now();
          const pending = {
            issues: [...held.issues.values()],
            filters: [...held.filters.values()],
          };
          held.issues.clear();
          held.filters.clear();
          this.#dispatch(pending.issues, pending.filters);
          this.onWebhookSync(pending.filters);
        },
        Math.max(0, state.last + this.webhookThrottleMs - now),
      );
      held.timer.unref();
    }
    return { filters: [], coalesced: true };
  }

  #dispatch(issues: RepoRef[], filters: SyncFilter[]): void {
    for (const repo of issues) this.onIssueEvent(repo);
    for (const listener of this.#webhookListeners) listener(filters);
  }

  /** Stops held-back passes (shutdown). */
  close(): void {
    for (const state of this.#throttle.values()) clearTimeout(state.timer);
    this.#throttle.clear();
  }
}

const DELIVERY_TTL_MS = 24 * 60 * 60_000;
const DELIVERY_MAX = 1000;

const services = new WeakMap<AppContext, GitService>();

export function gitService(ctx: AppContext): GitService {
  let service = services.get(ctx);
  if (!service) services.set(ctx, (service = new GitService(ctx)));
  return service;
}
