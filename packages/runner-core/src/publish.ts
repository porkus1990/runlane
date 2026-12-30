/**
 * What happens after the agent of a code run (PLAN 6.5 steps 5 and 6): the runner, not the agent,
 * runs the tests, pushes the branch and opens the pull request. Plugged in as
 * `RunnerOptions.afterRun`.
 *
 * Hard rules (PLAN 7.5): never the default branch, never a forced push. The token exists only in
 * the runner; the push happens from a fresh repository, so that neither hooks nor configuration the
 * agent may have written into the mirror run with the token in their environment.
 */
import {
  errorLog,
  renderSystemText,
  SystemError,
  systemLog,
  type SystemCode,
  type SystemParam,
} from '@runlane/shared';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createHostedProvider, type GitProvider, type PrInfo } from '@runlane/providers';
import type { ProjectRepo, RunEventData, RunResult } from '@runlane/shared';
import { agentEnv, gitSecret } from './env.ts';
import { followUp, loadHooks, newProjectOf, type LoadedHooks } from './new-project.ts';
import { exec } from './process.ts';
import { shareRunDiff } from './run-diff.ts';
import type { RunnerOptions } from './runner.ts';
import {
  authEnv,
  gitEnv,
  isEmptyRemote,
  tokenFor,
  withCleanRepo,
  type Workspace,
} from './worktrees.ts';
import { restrictionOf } from './mcp.ts';
import { trimTrailingSlashes } from './trim-slashes.ts';

export interface PublishOptions {
  /** Address for the link to the card if the server does not name its public one. */
  serverUrl?: string;
  /** Tests pass a fake provider. */
  providerFor?: (repo: ProjectRepo, token: string, baseUrl?: string) => GitProvider;
  testTimeoutMs?: number;
  /** Follow-up hooks of new projects; default: the file on this machine, read once. */
  hooks?: LoadedHooks;
}

type AfterRun = NonNullable<RunnerOptions['afterRun']>;

const TEST_TIMEOUT_MS = 30 * 60_000;
const OUTPUT_TAIL = 4000;
const MAX_FILES = 500;
/** For calls in the worktree, which run with the agent's environment (no token). */
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

export function createPublishStep(options: PublishOptions = {}): AfterRun {
  const providerFor =
    options.providerFor ??
    ((repo, token, baseUrl) =>
      createHostedProvider(repo.provider as 'github' | 'gitea' | 'gitlab', { token, baseUrl }));
  const hooks = options.hooks ?? loadHooks();

  const publish: AfterRun = async ({
    assignment,
    workspace,
    outcome,
    emit,
    signal,
    repositoryToken,
    uploadDiff,
    redact,
  }) => {
    const { card, project, repo, secrets } = assignment;
    if (!workspace || !repo || outcome.status !== 'succeeded') return outcome;

    const ref = `${project.slug.toUpperCase()}-${card.number}`;
    const log = (
      code: SystemCode,
      params?: Record<string, SystemParam>,
      level: 'info' | 'warn' = 'info',
    ) => emit(systemLog(level, code, params) satisfies RunEventData);
    /** Which of the runner's words in the result Runlane can translate. */
    const own: NonNullable<RunResult['system_texts']> = [];
    const result: RunResult = { ...(outcome.result ?? { summary: card.title }) };
    // Only the runner may name a pull request.
    delete result.pr_url;
    delete result.revision;
    delete result.no_changes;
    // An agent-supplied test claim is not a result of the configured runner command.
    delete result.tests;
    const openPoints = [...(result.open_points ?? [])];
    const unfinished = result.completed === false;

    /** For the review in the web app; `base` is `null` for the first commit of a project. */
    const share = (base: string | null, head: string, mergeable: boolean) =>
      shareRunDiff({
        mirror: workspace.mirror,
        base,
        head,
        mergeable,
        upload: uploadDiff,
        redact,
        log: (message, level, text) =>
          text
            ? log(text.code, text.params, level)
            : emit({ type: 'log', payload: { level, message } }),
        signal,
      });

    try {
      await commitLeftovers(workspace, ref, signal);
      // What an unfinished task already changed goes into its pull request as well, which says what
      // is missing. Without a host it stays on the local branch, where the next run goes on.
      if (unfinished && (workspace.initial || repo.provider === 'local')) {
        log('log.not_completed_kept', { branch: workspace.branch }, 'warn');
        if (!workspace.initial)
          await share(
            `refs/remotes/origin/${workspace.defaultBranch}`,
            `refs/heads/${workspace.branch}`,
            false,
          );
        return { ...outcome, result };
      }
      if (workspace.initial) {
        const mirror = (args: string[]) => git(workspace.mirror, args, { signal });
        const found = await exec(
          'git',
          ['rev-parse', '--verify', '--quiet', `refs/heads/${workspace.branch}`],
          { cwd: workspace.mirror, env: gitEnv(), signal },
        );
        if (found.code !== 0) throw new SystemError('log.nothing_created');
        const revision = found.stdout.trim();
        const names = await mirror(['ls-tree', '-r', '--name-only', revision]);
        result.files_changed = names.split('\n').filter(Boolean).slice(0, MAX_FILES);
        await test(assignment, workspace, result, openPoints, log, signal, own);
        await share(null, revision, false);
        const token = repositoryToken ? await repositoryToken('push') : gitSecret(secrets, 'TOKEN');
        const base = gitSecret(secrets, 'BASE_URL');
        await pushFirst(
          workspace,
          revision,
          tokenFor(repo, workspace.remoteUrl, token, base),
          signal,
        );
        log('log.first_commit_pushed', { branch: workspace.branch });
        return { ...outcome, result };
      }
      const base = `refs/remotes/origin/${workspace.defaultBranch}`;
      const head = `refs/heads/${workspace.branch}`;
      const mirror = (args: string[]) => git(workspace.mirror, args, { signal });
      if ((await mirror(['rev-list', '--count', `${base}..${head}`])) === '0') {
        log('log.no_changes');
        result.no_changes = true;
        return { ...outcome, result };
      }
      const names = await mirror(['diff', '--name-only', `${base}...${head}`]);
      result.files_changed = names.split('\n').filter(Boolean).slice(0, MAX_FILES);

      result.revision = await mirror(['rev-parse', head]);
      await test(assignment, workspace, result, openPoints, log, signal, own);
      if ((await mirror(['rev-parse', head])) !== result.revision)
        throw new SystemError('log.branch_changed_in_tests');
      await share(
        base,
        result.revision,
        repo.provider === 'local' && isAbsolute(workspace.remoteUrl),
      );

      // Without a host there is nothing to send to, unless the remote is a folder on this machine.
      if (repo.provider === 'local' && !isAbsolute(workspace.remoteUrl)) {
        log('log.result_on_branch', { branch: workspace.branch });
        return { ...outcome, result };
      }
      const token = repositoryToken ? await repositoryToken('fetch') : gitSecret(secrets, 'TOKEN');
      const baseUrl = gitSecret(secrets, 'BASE_URL');
      if (repo.provider !== 'local' && !token) {
        throw new SystemError('log.token_missing');
      }
      await push(
        workspace,
        result.revision,
        tokenFor(repo, workspace.remoteUrl, token, baseUrl),
        signal,
        repositoryToken
          ? async () => tokenFor(repo, workspace.remoteUrl, await repositoryToken('push'), baseUrl)
          : undefined,
      );
      log('log.branch_pushed', { branch: workspace.branch });

      if (repo.provider === 'local') {
        log('log.local_result', { stat: await mirror(['diff', '--stat', `${base}...${head}`]) });
        return { ...outcome, result };
      }
      const address = assignment.public_url ?? options.serverUrl;
      const link = address
        ? `${trimTrailingSlashes(address)}/projects/${project.slug}/${ref}`
        : null;
      const reader = providerFor(
        repo,
        repositoryToken ? await repositoryToken('inspect') : token!,
        baseUrl,
      );
      const issue = card.external_ref;
      const number =
        issue?.provider === 'github' && issue.type === 'issue'
          ? /^([^/]+\/[^/#]+)#(\d+)$/.exec(issue.id)
          : null;
      const linkedIssue =
        number?.[1]?.toLowerCase() === `${repo.owner}/${repo.name}`.toLowerCase()
          ? Number(number[2])
          : undefined;
      const pr = await publishPr(
        reader,
        repo,
        {
          head: workspace.branch,
          base: workspace.defaultBranch,
          title: `${ref}: ${card.title}`,
          body: prBody(ref, result, link, linkedIssue),
        },
        repositoryToken
          ? async () => providerFor(repo, await repositoryToken('pull'), baseUrl)
          : undefined,
      );
      signal.throwIfAborted();
      result.pr_url = pr.url;
      log('log.pull_request', { number: pr.number, url: pr.url });
      return { ...outcome, result };
    } catch (error) {
      // Cancelled or timed out: the runner reports the reason.
      if (signal.aborted) return { ...outcome, result };
      emit(errorLog('error', error));
      // The report about what is missing matters more than a pull request that did not work out.
      if (unfinished) {
        log('log.not_completed_kept', { branch: workspace.branch }, 'warn');
        return { ...outcome, result };
      }
      return { ...outcome, status: 'failed', exit_reason: 'publish_failed', result };
    }
  };

  async function test(
    assignment: Parameters<AfterRun>[0]['assignment'],
    workspace: Workspace,
    result: RunResult,
    openPoints: string[],
    log: (code: SystemCode, params?: Record<string, SystemParam>, level?: 'info' | 'warn') => void,
    signal: AbortSignal,
    own: NonNullable<RunResult['system_texts']>,
  ): Promise<void> {
    const point = (code: SystemCode) => {
      const message = renderSystemText('de', { code });
      openPoints.push(message);
      own.push({ message, code });
    };
    const command = assignment.project.defaults.test_command;
    // The tests are code the agent may have written: where it got no shell, none of it runs here.
    if (command && restrictionOf(assignment.mcp_config)) {
      point('point.tests_no_shell');
    } else if (command) {
      log('log.tests', { command });
      result.tests = await runTests(command, workspace.workdir, signal, options.testTimeoutMs);
      if (!result.tests.passed) {
        point('point.tests_failed');
        log('log.tests_failed', undefined, 'warn');
      }
    }
    if (openPoints.length > 0) result.open_points = openPoints;
    if (own.length > 0) result.system_texts = [...(result.system_texts ?? []), ...own];
  }

  // Follow-up of a new project (PLAN 10.2 step 5): only after the code is where it belongs.
  return async (input) => {
    const done = await publish(input);
    const { assignment, workspace, emit, signal } = input;
    const marker = newProjectOf(assignment.mcp_config);
    if (!marker || !workspace || done.status !== 'succeeded') return done;
    if (done.result?.completed === false) return done;
    const token = gitSecret(assignment.secrets, 'TOKEN');
    /** Which of the problems Runlane can translate. */
    const own: NonNullable<RunResult['system_texts']> = [];
    const problems = await followUp({
      marker,
      workspace,
      token: assignment.repo
        ? tokenFor(
            assignment.repo,
            workspace.remoteUrl,
            token,
            gitSecret(assignment.secrets, 'BASE_URL'),
          )
        : undefined,
      config: hooks,
      log: (message, level = 'info', text) => {
        if (!text) return emit({ type: 'log', payload: { level, message } });
        emit(systemLog(level, text.code, text.params));
        if (level === 'warn') own.push({ message, ...text });
      },
      signal,
    }).catch((error: Error) => [error.message]);
    if (problems.length === 0) return done;
    const result = done.result ?? { summary: assignment.card.title };
    return {
      ...done,
      result: {
        ...result,
        open_points: [...(result.open_points ?? []), ...problems],
        system_texts: [...(result.system_texts ?? []), ...own],
      },
    };
  };
}

async function publishPr(
  provider: GitProvider,
  repo: ProjectRepo,
  pr: { head: string; base: string; title: string; body: string },
  writer?: () => Promise<GitProvider>,
): Promise<PrInfo> {
  const existing = await provider.findPullRequest(repo, pr.head);
  const target = writer ? await writer() : provider;
  if (!existing) return target.openPullRequest(repo, pr);
  return target.updatePullRequest(repo, existing.number, { body: pr.body });
}

function prBody(ref: string, result: RunResult, link: string | null, linkedIssue?: number): string {
  const unfinished = result.completed === false;
  const parts = unfinished
    ? [`**Noch nicht fertig.** ${result.missing ?? ''}`.trim(), result.summary]
    : [result.summary];
  if (result.tests) {
    const state = result.tests.passed ? 'bestanden' : '**fehlgeschlagen**';
    parts.push(`Tests (\`${result.tests.command}\`): ${state}`);
  }
  if (result.open_points?.length) {
    parts.push(['Offene Punkte:', ...result.open_points.map((p) => `- ${p}`)].join('\n'));
  }
  if (!unfinished) parts.push(`Closes ${ref}`);
  if (!unfinished && linkedIssue && Number.isSafeInteger(linkedIssue))
    parts.push(`Closes #${linkedIssue}`);
  if (link) parts.push(`Karte: ${link}`);
  return parts.join('\n\n');
}

async function git(
  cwd: string,
  args: string[],
  { signal, env }: { signal: AbortSignal; env?: Record<string, string | undefined> },
): Promise<string> {
  const result = await exec('git', args, {
    cwd,
    env: env ?? gitEnv(),
    signal,
    timeoutMs: 15 * 60_000,
  });
  if (result.code !== 0) {
    const command = args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '-c');
    throw new SystemError('log.git_failed', {
      command: command ?? '',
      output: result.stderr.trim().slice(-2000),
    });
  }
  return result.stdout.trim();
}

/**
 * The only push to a default branch (PLAN 10.2 step 3): the very first one into a repository that
 * still has no ref at all. Without `+` git refuses if somebody else was faster.
 */
async function pushFirst(
  { mirror, branch, remoteUrl }: Workspace,
  revision: string,
  token: string | undefined,
  signal: AbortSignal,
): Promise<void> {
  const ref = `refs/heads/${branch}`;
  const auth = authEnv(remoteUrl, token);
  if (!(await isEmptyRemote(remoteUrl, auth, signal))) {
    throw new SystemError('log.remote_not_empty');
  }
  await withCleanRepo(async (clean) => {
    await mkdir(join(clean, 'objects', 'info'), { recursive: true });
    await writeFile(join(clean, 'objects', 'info', 'alternates'), `${join(mirror, 'objects')}\n`);
    await git(clean, ['update-ref', ref, revision], { signal });
    const env = gitEnv(auth);
    await pushRef(clean, remoteUrl, ref, revision, signal, env, env);
  });
}

/** Commits what the agent left uncommitted. Runs without any token in the environment. */
async function commitLeftovers(
  { workdir, branch, initial }: Workspace,
  ref: string,
  signal: AbortSignal,
): Promise<void> {
  const run = (args: string[]) =>
    git(workdir, [...NO_HOOKS, ...args], { signal, env: agentEnv(process.env) });
  // A repository without a commit has no `HEAD` to parse, only the branch it will be on.
  const current = await run(
    initial ? ['symbolic-ref', '--short', 'HEAD'] : ['rev-parse', '--abbrev-ref', 'HEAD'],
  );
  if (current !== branch) {
    throw new SystemError('log.branch_switched', { current, branch });
  }
  if ((await run(['status', '--porcelain'])) === '') return;
  await run(['add', '--all']);
  await run([
    '-c',
    'user.name=Runlane',
    '-c',
    'user.email=runlane@localhost',
    'commit',
    '--quiet',
    '--no-verify',
    '-m',
    `${ref}: Änderungen aus dem Lauf`,
  ]);
}

async function runTests(
  command: string,
  cwd: string,
  signal: AbortSignal,
  timeoutMs = TEST_TIMEOUT_MS,
): Promise<NonNullable<RunResult['tests']>> {
  try {
    const done = await exec(command, [], {
      cwd,
      env: agentEnv(process.env),
      shell: true,
      signal,
      timeoutMs,
    });
    const output = `${done.stdout}\n${done.stderr}`.trim().slice(-OUTPUT_TAIL);
    return { command, passed: done.code === 0, output };
  } catch (error) {
    signal.throwIfAborted();
    return { command, passed: false, output: (error as Error).message };
  }
}

/**
 * Pushes the run branch from a throwaway repository that borrows the objects of the mirror.
 * The refspec has no `+`, so anything but a fast-forward is refused by git.
 */
async function push(
  workspace: Workspace,
  revision: string,
  token: string | undefined,
  signal: AbortSignal,
  writeToken?: () => Promise<string | undefined>,
): Promise<void> {
  const { mirror, branch, remoteUrl, defaultBranch } = workspace;
  if (branch === defaultBranch) throw new SystemError('log.never_push_default');
  const ref = `refs/heads/${branch}`;

  await withCleanRepo(async (clean) => {
    await mkdir(join(clean, 'objects', 'info'), { recursive: true });
    await writeFile(join(clean, 'objects', 'info', 'alternates'), `${join(mirror, 'objects')}\n`);
    await git(clean, ['update-ref', ref, revision], { signal });

    const env = gitEnv(authEnv(remoteUrl, token));
    const refs = (
      await git(clean, ['ls-remote', '--symref', '--', remoteUrl, 'HEAD', ref], {
        signal,
        env,
      })
    ).split('\n');
    if (refs.some((line) => line.startsWith(`ref: ${ref}\t`))) {
      throw new SystemError('log.never_push_default');
    }
    if (refs.includes(`${revision}\t${ref}`)) return;
    const writeEnv = writeToken ? gitEnv(authEnv(remoteUrl, await writeToken())) : env;
    await pushRef(clean, remoteUrl, ref, revision, signal, env, writeEnv);
  });
}

async function pushRef(
  cwd: string,
  url: string,
  ref: string,
  revision: string,
  signal: AbortSignal,
  readEnv: ReturnType<typeof gitEnv>,
  writeEnv: ReturnType<typeof gitEnv>,
) {
  try {
    await git(cwd, ['push', '--quiet', '--no-verify', '--', url, `${ref}:${ref}`], {
      signal,
      env: writeEnv,
    });
  } catch (error) {
    // The Git server may have applied the ref update before the acknowledgement was lost.
    if (signal.aborted) throw error;
    const refs = await git(cwd, ['ls-remote', '--refs', '--', url, ref], {
      signal,
      env: readEnv,
    }).catch(() => '');
    if (!refs.split('\n').includes(`${revision}\t${ref}`)) throw error;
  }
}
