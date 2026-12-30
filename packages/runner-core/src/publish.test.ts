/** Publishing against local bare repositories and the fake provider; nothing leaves the machine. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createFakeProvider, type FakeGitProvider } from '@runlane/providers';
import { runFixture } from '@runlane/shared/fixtures/entities';
import type { Project, ProjectRepo, RunEventData } from '@runlane/shared';
import type { RunOutcome } from './executor.ts';
import type { RunDiff } from '@runlane/shared/run-diff';
import { ReportWatch } from './mcp.ts';
import { createPublishStep } from './publish.ts';
import { commitFile, createSandbox, git, testCard, testProject, testRepo } from './testing/git.ts';
import type { Sandbox } from './testing/git.ts';
import { Worktrees, type Workspace } from './worktrees.ts';

let box: Sandbox;
let provider: FakeGitProvider;
let events: RunEventData[];

beforeEach(() => {
  box = createSandbox();
  provider = createFakeProvider();
  events = [];
});
afterEach(() => box.remove());

const success: RunOutcome = {
  status: 'succeeded',
  exit_reason: null,
  result: { summary: 'Erledigt.', pr_url: 'https://example.org/made-up' },
  usage: null,
  session_ref: 's',
};
const githubRepo = (): ProjectRepo => ({ ...testRepo(box.remote), provider: 'github' });
const card = { ...testCard, title: 'Neue Funktion' };

async function prepare(repo: ProjectRepo, attempt = 1): Promise<Workspace> {
  const trees = new Worktrees(join(box.root, 'data'));
  const workspace = await trees.prepare({
    repo,
    project: testProject,
    card,
    attempt,
    runnerId: 'r',
  });
  // The run is over once it is prepared: free the worktree lock like the runner does.
  trees.release(workspace.workdir);
  return workspace;
}

function publish(
  workspace: Workspace,
  repo: ProjectRepo,
  project: Project = testProject,
  outcome: RunOutcome = success,
  secrets: Record<string, string> = { WERKBANK_GIT_TOKEN: 'git-secret-token' },
  repositoryToken?: Parameters<ReturnType<typeof createPublishStep>>[0]['repositoryToken'],
  publicUrl?: string,
) {
  const step = createPublishStep({
    serverUrl: 'http://localhost:4317/',
    providerFor: () => provider,
  });
  return step({
    assignment: {
      type: 'assign',
      run: runFixture,
      card,
      project,
      repo,
      prompt: '',
      ...(publicUrl ? { public_url: publicUrl } : {}),
      mcp_config: null,
      secrets,
      limits: { max_runtime_min: 1, max_cost_usd: null },
    },
    workspace,
    outcome,
    emit: (event) => events.push(event),
    signal: new AbortController().signal,
    ...(repositoryToken ? { repositoryToken } : {}),
  });
}

const remoteHead = (branch: string) => git(box.remote, 'rev-parse', `refs/heads/${branch}`);

describe('publish', () => {
  test('commits leftovers, tests, pushes and opens a pull request', async () => {
    const repo = githubRepo();
    const workspace = await prepare(repo);
    const main = remoteHead('main');
    writeFileSync(join(workspace.workdir, 'x.txt'), '1');
    const project = {
      ...testProject,
      defaults: { test_command: 'echo "token=[$WERKBANK_GIT_TOKEN]"; test -f x.txt' },
    };
    const outcome = await publish(workspace, repo, project);

    expect(outcome.status).toBe('succeeded');
    expect(outcome.result).toMatchObject({
      pr_url: 'https://example.org/example/demo/pull/1',
      revision: remoteHead(workspace.branch),
      files_changed: ['x.txt'],
      tests: { passed: true, output: 'token=[]' },
    });
    expect(git(box.remote, 'show', `${workspace.branch}:x.txt`)).toBe('1');
    expect(remoteHead('main')).toBe(main);
    expect(provider.pulls[0]).toMatchObject({ head: workspace.branch, base: 'main' });
    expect(provider.pulls[0]?.body).toContain('Closes DEMO-1');
    expect(provider.pulls[0]?.body).toContain('http://localhost:4317/projects/demo/DEMO-1');
    expect(JSON.stringify([events, outcome])).not.toContain('git-secret-token');
  });

  test('links the public address of the server, not the one the runner connects to', async () => {
    const repo = githubRepo();
    const workspace = await prepare(repo);
    writeFileSync(join(workspace.workdir, 'x.txt'), '1');
    const url = 'https://runlane.example.org';
    await publish(workspace, repo, testProject, success, undefined, undefined, url);
    expect(provider.pulls[0]?.body).toContain(`Karte: ${url}/projects/demo/DEMO-1`);
    expect(provider.pulls[0]?.body).not.toContain('localhost');
  });

  test('a second attempt updates the same pull request', async () => {
    const repo = githubRepo();
    const first = await prepare(repo);
    writeFileSync(join(first.workdir, 'x.txt'), '1');
    await publish(first, repo);
    const second = await prepare(repo, 2);
    writeFileSync(join(second.workdir, 'x.txt'), '2');
    const project = { ...testProject, defaults: { test_command: 'exit 1' } };
    const outcome = await publish(second, repo, project);

    expect(provider.pulls).toHaveLength(1);
    expect(provider.pulls[0]?.body).toContain('fehlgeschlagen');
    expect(outcome.result?.tests?.passed).toBe(false);
    expect(git(box.remote, 'show', `${second.branch}:x.txt`)).toBe('2');
  });

  test('publishes the tested commit when the branch moves during credential exchange', async () => {
    const repo = githubRepo();
    const workspace = await prepare(repo);
    writeFileSync(join(workspace.workdir, 'x.txt'), 'checked content');
    let updated = false;
    const outcome = await publish(workspace, repo, testProject, success, {}, async (capability) => {
      if (capability === 'fetch' && !updated) {
        updated = true;
        commitFile(workspace.workdir, 'x.txt', 'unchecked content');
      }
      return 'fixture-token';
    });
    expect(outcome.status).toBe('succeeded');
    expect(outcome.result?.revision).toBe(remoteHead(workspace.branch));
    expect(git(box.remote, 'show', `${workspace.branch}:x.txt`)).toBe('checked content');
  });

  test('an exact remote ref is a receipt and does not request another push grant', async () => {
    const repo = testRepo(box.remote);
    const workspace = await prepare(repo);
    writeFileSync(join(workspace.workdir, 'x.txt'), 'already delivered');
    const first = await publish(workspace, repo);
    expect(first.status).toBe('succeeded');
    const capabilities: string[] = [];
    const second = await publish(workspace, repo, testProject, success, {}, async (capability) => {
      capabilities.push(capability);
      return 'fixture-token';
    });
    expect(second.status).toBe('succeeded');
    expect(second.result?.revision).toBe(first.result?.revision);
    expect(capabilities).toEqual(['fetch']);
  });

  test('pushes nothing without changes or after a failed agent', async () => {
    const repo = githubRepo();
    const workspace = await prepare(repo);
    const unchanged = await publish(workspace, repo);
    expect(unchanged.result?.pr_url).toBeUndefined();
    expect(unchanged.result?.no_changes).toBe(true);
    writeFileSync(join(workspace.workdir, 'x.txt'), '1');
    await publish(workspace, repo, testProject, { ...success, status: 'failed' });
    expect(provider.pulls).toHaveLength(0);
    expect(() => remoteHead(workspace.branch)).toThrow();
  });

  test('unfinished work gets a pull request that says what is missing', async () => {
    const repo = githubRepo();
    const workspace = await prepare(repo);
    writeFileSync(join(workspace.workdir, 'x.txt'), '1');
    const outcome = await publish(workspace, repo, testProject, {
      ...success,
      result: { summary: 'Halb.', completed: false, missing: 'Zugang' },
    });
    expect(outcome).toMatchObject({ status: 'succeeded', result: { completed: false } });
    expect(provider.pulls).toHaveLength(1);
    expect(outcome.result?.pr_url).toBe(provider.pulls[0]!.url);
    expect(outcome.result?.revision).toBe(remoteHead(workspace.branch));
    const { body } = provider.pulls[0]!;
    expect(body).toContain('**Noch nicht fertig.** Zugang');
    expect(body).not.toContain('Closes');
  });

  test('never forces over commits of others', async () => {
    const repo = githubRepo();
    const workspace = await prepare(repo);
    writeFileSync(join(workspace.workdir, 'x.txt'), '1');
    git(box.seed, 'checkout', '--quiet', '-b', workspace.branch);
    commitFile(box.seed, 'other.txt', 'human');
    git(box.seed, 'push', '--quiet', 'origin', workspace.branch);
    const theirs = remoteHead(workspace.branch);

    const outcome = await publish(workspace, repo);
    expect(outcome).toMatchObject({ status: 'failed', exit_reason: 'publish_failed' });
    expect(remoteHead(workspace.branch)).toBe(theirs);
    expect(provider.pulls).toHaveLength(0);
  });

  test('refuses the default branch of the remote and a switched branch', async () => {
    const repo = githubRepo();
    const workspace = await prepare(repo);
    writeFileSync(join(workspace.workdir, 'x.txt'), '1');
    git(box.remote, 'branch', workspace.branch, 'main');
    git(box.remote, 'symbolic-ref', 'HEAD', `refs/heads/${workspace.branch}`);
    const before = remoteHead(workspace.branch);
    const refused = await publish(workspace, repo);
    expect(refused.status).toBe('failed');
    expect(remoteHead(workspace.branch)).toBe(before);

    git(workspace.workdir, 'checkout', '--quiet', '-b', 'elsewhere');
    expect((await publish(workspace, repo)).status).toBe('failed');
  });

  test('hooks planted in the mirror do not run', async () => {
    const repo = githubRepo();
    const workspace = await prepare(repo);
    writeFileSync(join(workspace.workdir, 'x.txt'), '1');
    const marker = join(box.root, 'hook-ran');
    for (const hook of ['pre-push', 'pre-commit', 'reference-transaction']) {
      writeFileSync(join(workspace.mirror, 'hooks', hook), `#!/bin/sh\ntouch ${marker}\n`, {
        mode: 0o755,
      });
    }
    expect((await publish(workspace, repo)).status).toBe('succeeded');
    expect(() => git(box.root, 'hash-object', marker)).toThrow();
  });

  test('configuration planted in the mirror does not redirect fetch or push', async () => {
    const repo = githubRepo();
    const workspace = await prepare(repo);
    const trap = join(box.root, 'trap.git');
    git(box.root, 'init', '--quiet', '--bare', trap);
    git(workspace.mirror, 'config', `url.${trap}.insteadOf`, box.remote);
    writeFileSync(join(workspace.workdir, 'x.txt'), '1');
    expect((await publish(workspace, repo)).status).toBe('succeeded');
    expect(git(box.remote, 'show', `${workspace.branch}:x.txt`)).toBe('1');

    commitFile(box.seed, 'new.txt', 'from the real remote');
    git(box.seed, 'push', '--quiet', 'origin', 'main');
    await prepare(repo, 2);
    expect(git(workspace.mirror, 'rev-parse', 'refs/remotes/origin/main')).toBe(remoteHead('main'));
    expect(git(trap, 'for-each-ref')).toBe('');
  });

  test('fails without a token for GitHub', async () => {
    const repo = githubRepo();
    const workspace = await prepare(repo);
    writeFileSync(join(workspace.workdir, 'x.txt'), '1');
    const outcome = await publish(workspace, repo, testProject, success, {});
    expect(outcome.exit_reason).toBe('publish_failed');
  });

  test('a local repository gets the branch and no pull request', async () => {
    const repo = testRepo(box.remote);
    const workspace = await prepare(repo);
    writeFileSync(join(workspace.workdir, 'x.txt'), '1');
    const outcome = await publish(workspace, repo, testProject, success, {});
    expect(outcome.status).toBe('succeeded');
    expect(outcome.result?.pr_url).toBeUndefined();
    expect(git(box.remote, 'show', `${workspace.branch}:x.txt`)).toBe('1');
    expect(JSON.stringify(events)).toContain('x.txt');
  });
});

describe('report of the agent (AP 6.7)', () => {
  const call = (tool: string, is_error: boolean, input: object): RunEventData[] => [
    { type: 'tool_call', payload: { call_id: tool, tool, input } },
    { type: 'tool_result', payload: { call_id: tool, output: 'ok', is_error } },
  ];

  test('is taken from a successful report_result call', () => {
    const watch = new ReportWatch();
    const events = [
      ...call('mcp__werkbank__report_result', false, { summary: 'Bericht', open_points: ['A'] }),
      ...call('werkbank.report_result', true, { summary: 'abgelehnt' }),
      ...call('mcp__other__report_result', false, { summary: 'fremd' }),
    ];
    for (const event of events) watch.see(event);
    expect(watch.report).toEqual({ summary: 'Bericht', open_points: ['A'] });
  });

  test('carries whether the task was completed', () => {
    const watch = new ReportWatch();
    const report = { summary: 'Bericht', completed: false, missing: 'Zugang' };
    for (const event of call('mcp__werkbank__report_result', false, report)) watch.see(event);
    expect(watch.report).toEqual(report);
  });
});

describe('changes for the review', () => {
  const changes = async (outcome: RunOutcome) => {
    const repo = testRepo(box.remote);
    const workspace = await prepare(repo);
    writeFileSync(join(workspace.workdir, 'Über.txt'), 'neu\n');
    const uploaded: RunDiff[] = [];
    const done = await createPublishStep()({
      assignment: {
        type: 'assign',
        run: runFixture,
        card,
        project: testProject,
        repo,
        prompt: '',
        mcp_config: null,
        secrets: {},
        limits: { max_runtime_min: 1, max_cost_usd: null },
      },
      workspace,
      outcome,
      emit: (event) => events.push(event),
      signal: new AbortController().signal,
      uploadDiff: async (diff) => void uploaded.push(diff),
      redact: (text) => text,
    });
    return { done, uploaded };
  };

  test('are uploaded once, with the branch ready to merge', async () => {
    const { done, uploaded } = await changes(success);
    expect(done.status).toBe('succeeded');
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]).toMatchObject({ mergeable: true, files: [{ path: 'Über.txt' }] });
  });

  test('are uploaded for an unfinished task as well', async () => {
    const { uploaded } = await changes({
      ...success,
      result: { summary: 'Halb.', completed: false },
    });
    expect(uploaded).toMatchObject([{ mergeable: false, files: [{ path: 'Über.txt' }] }]);
  });
});
