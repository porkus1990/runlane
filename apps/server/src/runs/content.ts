/** What a run is given: repository, executor, prompt, plugin tools and secrets. */
import type { AppContext } from '../context.ts';
import { handsFree } from '../automation/hands-free.ts';
import { getPolicy, isManaged, standing } from '../automation/store.ts';
import { ownedCard } from '../automation/owner.ts';
import { namedNumbers } from '../automation/pull-link.ts';
import { levelOf } from './state.ts';
import { type EnqueueOptions } from './common.ts';
import { type GatewayConfig } from '@runlane/mcp-gateway';
import { buildPrompt } from '@runlane/prompts';
import {
  type Approval,
  type ApprovalLevel,
  type Card,
  type KnowledgeVersion,
  type Project,
  type Run,
  type Runner,
} from '@runlane/shared';
import { CONTINUED, planApproved } from '../approvals/store.ts';
import { builtinToolsFor } from '@runlane/runner-core/restricted';
import { cardRef } from '../board/common.ts';
import { AppError } from '../errors.ts';
import { pluginHost } from '../plugins/host.ts';
import { pluginRuntime, pluginService, type RunPlugins } from '../plugins/runtime.ts';
import { executionCurrent } from '../runners/execution.ts';
import { githubAppToken, isGithubApp } from '../git/github-app.ts';
import { issueGitGrant, RUNNER_GIT_PATH } from '../git/runner-grant.ts';
import { gitService } from '../git/service.ts';
import { newProjectPrompt } from '../new-project/service.ts';
import { runRepo } from '../new-project/state.ts';
import { followUps } from './follow-ups.ts';
import { runActor } from './movement.ts';
import { mayRelease, readKeyScope, recordRelease, type KeyCaller } from './key-scope.ts';

/**
 * Actions never work in a repository, so they get neither branch nor pull request (PLAN 6.6).
 * `null`: the run works without a repository (PLAN 6.6, plan phase of a new project).
 */
export function runRepository(ctx: AppContext, card: Card): ReturnType<typeof runRepo> {
  return card.kind === 'action' ? null : runRepo(ctx, card);
}

/**
 * A follow-up run stays with the executor of its parent. A new run without a repository goes to
 * `agent-sdk` if the server can run it, that is with an API key (D-08).
 */
export function fallbackExecutor(ctx: AppContext, parent: Run | null, card: Card): string {
  if (parent) return parent.executor;
  const sdk =
    (card.kind === 'action' || card.kind === 'research') &&
    !runRepository(ctx, card) &&
    providerKey(ctx, 'anthropic', {
      runnerKind: 'embedded',
      tokenProjectId: null,
      projectId: card.project_id,
    }) !== undefined &&
    ctx.repos.runners
      .list()
      .some((r) => r.kind === 'embedded' && r.capabilities.executors.includes('agent-sdk'));
  return sdk ? 'agent-sdk' : 'claude-code';
}

export function buildRunPrompt(
  ctx: AppContext,
  card: Card,
  project: Project,
  level: ApprovalLevel,
  parent: Run | null,
  knowledge: KnowledgeVersion[],
  feedback?: string,
  answer?: EnqueueOptions['answer'],
  approval?: Approval,
): string {
  const newProject = newProjectPrompt(ctx, card);
  if (approval?.kind === 'create_repo' && newProject?.phase === 'code') approval = undefined;
  const profile = card.agent_config.profile;
  const instructions = {
    developer:
      'Implementiere die Aufgabe in kleinen, nachvollziehbaren Schritten und prüfe das Ergebnis.',
    reviewer:
      'Erstelle einen Prüfbericht. Ordne konkrete Befunde nach Auswirkung und nenne Belege. Ändere keine Dateien.',
    designer:
      'Prüfe Informationshierarchie, Bedienbarkeit, Kontrast, Tastatursteuerung und mobile Darstellung.',
    tester:
      'Prüfe den Normalfall, Fehlerfälle und Randfälle. Dokumentiere reproduzierbare Ergebnisse und Testlücken.',
    planner:
      'Plane die Aufgabe und dokumentiere Abhängigkeiten und Abnahmekriterien. Ändere und veröffentliche keine Dateien.',
  };
  const continued = !!parent && CONTINUED.includes(parent.exit_reason ?? '');
  const retried =
    parent && !answer && !approval && ['failed', 'cancelled', 'timed_out'].includes(parent.status)
      ? parent
      : null;
  return ctx.redactor.redact(
    buildPrompt({
      ref: cardRef(project, card),
      ...(isManaged(ctx, card.id) && standing(getPolicy(ctx, project.id))
        ? { decideAlone: true }
        : {}),
      ...(isManaged(ctx, card.id) && standing(getPolicy(ctx, project.id))
        ? { allByItself: true, doneParts: doneParts(ctx, card, project) }
        : {}),
      knowledge,
      card: profile ? { ...card, body: instructions[profile] + '\n\n' + card.body } : card,
      project: newProject ? { ...project, defaults: {}, rules: '' } : project,
      repo: runRepository(ctx, card),
      ...(newProject ? { newProject } : {}),
      // Actions and research without a repository (PLAN 6.6).
      ...(newProject || runRepository(ctx, card) || card.kind === 'code'
        ? {}
        : {
            action: {
              // A run that continues after the approved plan only carries it out.
              // The automation works without a step by a person; a call with an effect outside is
              // still put before the owner by the gateway.
              planRequired:
                level !== 'none' &&
                !(level === 'external' && isManaged(ctx, card.id)) &&
                !(continued && planApproved(ctx, parent!)),
              pullRequests: isManaged(ctx, card.id) && handsFree(getPolicy(ctx, card.project_id)),
              web: level !== 'every_step' && builtinToolsFor(card, project).length > 0,
            },
          }),
      comments: ctx.repos.cardComments.listByCard(card.id),
      // The card names a pull request: the agent says which one it went on with.
      ...(card.kind === 'code' && !card.pr && ownedCard(ctx, card) && namedNumbers(card).size
        ? { namedPull: true }
        : {}),
      ...(retried ? { previousAttempt: previousAttempt(ctx, retried) } : {}),
      ...(answer ? { answer } : {}),
      ...(approval && approval.status !== 'pending'
        ? {
            approval: {
              id: approval.id,
              status: approval.status,
              title: String(approval.request.title ?? approval.kind),
              note: approval.note,
              tool: typeof approval.request.tool === 'string' ? approval.request.tool : null,
              text: typeof approval.request.text === 'string' ? approval.request.text : '',
            },
          }
        : {}),
      planPhase: !newProject && level === 'plan' && !(continued && planApproved(ctx, parent!)),
      ...(feedback === undefined
        ? {}
        : { rework: { feedback, previousSummary: parent?.result?.summary ?? null } }),
    }),
  );
}

function doneParts(ctx: AppContext, card: Card, project: Project): string[] {
  return followUps(ctx, card.id)
    .filter((part) => part.role === 'done' && !part.archived)
    .map((part) => `${cardRef(project, part)} · ${part.title}`);
}

function previousAttempt(ctx: AppContext, run: Run) {
  const error = ctx.repos.runEvents
    .listByRun(run.id)
    .filter((e) => e.type === 'log' && e.payload.level === 'error')
    .at(-1);
  return {
    reason: run.exit_reason,
    summary: run.result?.summary ?? null,
    files: run.result?.files_changed ?? [],
    tests: run.result?.tests ?? null,
    error: typeof error?.payload.message === 'string' ? error.payload.message : null,
  };
}

/** The tools the card releases; a card of a plugin's kind without its own list gets the kind's. */
export function pluginTools(ctx: AppContext, card: Card): string[] {
  const defaults = () =>
    pluginService(ctx)
      .list()
      .flatMap((view) => (view.enabled ? (view.description?.card_kinds ?? []) : []))
      .find((kind) => kind.id === card.custom_kind)?.default_tools;
  return card.agent_config.tools ?? (card.custom_kind ? defaults() : undefined) ?? [];
}

/** Plugin tools released for the card, behind the gateway (AP 3.2). */
export function runPlugins(
  ctx: AppContext,
  run: Run,
  cardId: string,
  tools: string[],
  level: ApprovalLevel,
): RunPlugins {
  return pluginRuntime(ctx).forRun({
    runId: run.id,
    cardId,
    tools,
    approvalLevel: level,
  });
}

/** Kept for the first call, and in the job to rebuild it after a restart of the server. */
export function preparePlugins(ctx: AppContext, runId: string, config: GatewayConfig): void {
  const job = ctx.repos.jobs.findByRun(runId)!;
  ctx.repos.jobs.update(job.id, {
    payload: { ...job.payload, plugin_tools: config.tools },
  });
  pluginHost(ctx).prepare(runId, config);
}

/** The gateway configuration of a working run as `claim` made it. */
export function pluginConfig(ctx: AppContext, run: Run): GatewayConfig | null {
  const payload = ctx.repos.jobs.findByRun(run.id)?.payload;
  const tools = payload?.plugin_tools;
  if (!Array.isArray(tools)) return null;
  if (!executionCurrent(ctx, run)) return null;
  const plugins = runPlugins(ctx, run, run.card_id, tools as string[], levelOf(ctx, run));
  return plugins.secretive && payload?.execution_shell_locked !== true ? null : plugins.config;
}

export async function jobSecrets(
  ctx: AppContext,
  run: Run,
  repo: ReturnType<typeof runRepo>,
  runner: Runner,
  noShell: boolean,
): Promise<Record<string, string>> {
  const secrets: Record<string, string> = {};
  const actor = runActor(run.id);
  const projectId = ctx.repos.cards.get(run.card_id)!.project_id;
  const token = runner.token_id ? ctx.repos.apiTokens.get(runner.token_id) : undefined;
  const caller: KeyCaller = {
    runnerKind: runner.kind,
    tokenProjectId: token?.project_id ?? null,
    projectId,
  };
  // Only the secret this run needs is handed over, and each hand-over is audited (HW-3).
  const release = (connectionId: string) => {
    recordRelease(ctx, actor, run.id, connectionId, runner.id);
  };
  const appConnection =
    repo?.provider === 'github' && repo.connection_id && isGithubApp(ctx, repo.connection_id)
      ? repo.connection_id
      : undefined;
  // A connection limited to projects (HW-3) is not handed to a runner outside its reach.
  const appAllowed =
    !!appConnection &&
    mayRelease(
      readKeyScope(ctx.repos.connections.get(appConnection)?.config ?? {}),
      caller,
      () => true,
    );
  if (repo && appConnection && appAllowed) {
    if (runner.kind === 'cloud')
      throw new AppError(
        409,
        'github-app.runner',
        'Wähle für dieses Repository einen eingebetteten oder gekoppelten Runner.',
      );
    secrets.RUNLANE_GIT_TOKEN = await githubAppToken(
      ctx,
      appConnection,
      repo,
      { actor, purpose: 'git.fetch' },
      'fetch',
    );
    if (!noShell) {
      secrets.RUNLANE_GIT_GRANT = issueGitGrant(ctx, run.id, repo);
      secrets.RUNLANE_GIT_GRANT_PATH = RUNNER_GIT_PATH;
    }
    release(appConnection);
  } else if (repo && !appConnection) {
    // A legacy HTTPS token has write access. Reserve it for the trusted publishing path.
    if (noShell && repo.provider !== 'local') {
      throw new AppError(
        422,
        'execution.repository_credentials',
        'Dieses Repository braucht einen lesenden GitHub-App-Zugang für Läufe ohne Shell.',
      );
    }
    Object.assign(secrets, gitService(ctx).runSecrets(repo, run.id, caller, release));
  }
  const read = (id: string, purpose: string) => {
    const value = ctx.connections.getSecret(id, { actor, purpose });
    release(id);
    return value;
  };
  const anthropic = ['claude-code', 'agent-sdk'].includes(run.executor)
    ? providerKey(ctx, 'anthropic', caller)
    : undefined;
  if (anthropic) secrets.ANTHROPIC_API_KEY = read(anthropic, 'agent.run');
  // https://learn.chatgpt.com/docs/non-interactive-mode — only for codex exec.
  if (run.executor === 'codex-cli') {
    const key = providerKey(ctx, 'openai', caller);
    if (key) secrets.CODEX_API_KEY = read(key, 'agent.run');
  }
  return secrets;
}

/**
 * The provider connection for a run. By default only the embedded runner gets an Anthropic key:
 * a runner on someone's own machine uses its own login, and a key would silently switch it to
 * API billing. `config.use_for_runs` of the connection: `all` (every runner, a deliberate
 * choice), `none`, or `projects` (listed projects; project-bound runners only), see `key-scope.ts`.
 */
function providerKey(
  ctx: AppContext,
  provider: 'anthropic' | 'openai',
  caller: KeyCaller,
): string | undefined {
  const usable = ctx.connections
    .list(provider)
    .filter((c) => c.secret_hint !== null && c.status !== 'error')
    // Existing OpenAI connections must never switch a runner to paid API usage implicitly.
    .filter((c) =>
      mayRelease(readKeyScope(c.config), caller, (kind) =>
        provider === 'openai' ? false : kind === 'embedded',
      ),
    );
  return (usable.find((c) => c.status === 'ok') ?? usable[0])?.id;
}
