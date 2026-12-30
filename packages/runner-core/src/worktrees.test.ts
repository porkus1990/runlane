import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { commitFile, createSandbox, git, testCard, testProject, testRepo } from './testing/git.ts';
import type { Sandbox } from './testing/git.ts';
import * as environment from './env.ts';
import { authEnv, branchName, Worktrees, type PrepareInput } from './worktrees.ts';

let box: Sandbox;
let trees: Worktrees;
beforeEach(() => {
  box = createSandbox();
  trees = new Worktrees(join(box.root, 'data'));
});
afterEach(() => box.remove());

const input = (patch: Partial<PrepareInput> = {}): PrepareInput => ({
  repo: testRepo(box.remote),
  project: testProject,
  card: testCard,
  attempt: 1,
  runnerId: 'runner',
  ...patch,
});

describe('worktrees', () => {
  test('managed runner accepts only local repositories and remotes under its configured root', async () => {
    const root = join(box.root, 'projects');
    const managed = new Worktrees(join(box.root, 'data'), root);
    mkdirSync(root);
    const link = join(root, 'outside');
    symlinkSync(box.remote, link, 'dir');
    await expect(managed.prepare(input({ repo: testRepo(link) }))).rejects.toThrow(
      'freigegebenen Projektordner',
    );
    const clone = join(root, 'cloned');
    git(root, 'clone', '--quiet', box.remote, clone);
    await expect(managed.prepare(input({ repo: testRepo(clone) }))).rejects.toThrow(
      'freigegebenen Projektordner',
    );
  });

  test('creates a worktree on a new branch from the default branch', async () => {
    const ws = await trees.prepare(input());
    expect(ws.branch).toBe('runlane/demo-1-ueber-den-fehler-groesse-pruefen');
    expect(ws.workdir).toBe(join(box.root, 'data', 'worktrees', 'DEMO-1-1'));
    expect(readFileSync(join(ws.workdir, 'README.md'), 'utf8')).toBe('Demo\n');
    expect(git(ws.workdir, 'branch', '--show-current')).toBe(ws.branch);
  });

  test('an agent can commit without a git identity, and an own identity wins', async () => {
    const home = join(box.root, 'home');
    mkdirSync(home);
    vi.stubEnv('HOME', home);
    vi.stubEnv('XDG_CONFIG_HOME', home);
    // HOME isolates global config, but the CI image may also supply a system
    // identity. Both the probe and the worktree must see the same empty file.
    // Keep filtering inherited GIT_* settings in the production environment.
    const empty = join(home, 'system.gitconfig');
    writeFileSync(empty, '');
    vi.stubEnv('GIT_CONFIG_SYSTEM', empty);
    const clean = environment.agentEnv;
    const scoped = vi.spyOn(environment, 'agentEnv').mockImplementation((...args) => ({
      ...clean(...args),
      GIT_CONFIG_SYSTEM: empty,
    }));
    // Without the identity the test helper passes to git.
    const read = (cwd: string, key: string) =>
      execFileSync('git', ['config', key], { cwd, encoding: 'utf8' }).trim();
    try {
      const ws = await trees.prepare(input());
      expect(read(ws.workdir, 'user.email')).toBe('runlane@localhost');
      expect(read(ws.workdir, 'user.name')).toBe('Runlane');
      trees.release(ws.workdir);
      writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Ada\n\temail = ada@example.org\n');
      const next = await trees.prepare(input({ attempt: 2 }));
      expect(read(next.workdir, 'user.email')).toBe('ada@example.org');
      expect(read(next.workdir, 'user.name')).toBe('Ada');
    } finally {
      scoped.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  test('an agent cannot push from the worktree', async () => {
    const ws = await trees.prepare(input());
    commitFile(ws.workdir, 'a.txt', 'a');
    expect(() => git(ws.workdir, 'push', 'origin', 'HEAD')).toThrow();
    expect(git(box.remote, 'branch', '--list')).toBe('* main');
  });

  test('never touches the working directory of a configured local path', async () => {
    writeFileSync(join(box.seed, 'README.md'), 'fremde Änderung\n');
    writeFileSync(join(box.seed, 'neu.txt'), 'untracked\n');
    git(box.seed, 'checkout', '--quiet', '-b', 'eigene-arbeit');
    const before = [
      git(box.seed, 'status', '--porcelain'),
      git(box.seed, 'branch', '--list'),
      git(box.seed, 'worktree', 'list'),
    ];
    const ws = await trees.prepare(input({ repo: testRepo(box.seed) }));
    expect(ws.remoteUrl).toBe(box.remote);
    expect(readFileSync(join(ws.workdir, 'README.md'), 'utf8')).toBe('Demo\n');
    expect([
      git(box.seed, 'status', '--porcelain'),
      git(box.seed, 'branch', '--list'),
      git(box.seed, 'worktree', 'list'),
    ]).toEqual(before);
  });

  test('a per-runner path wins over local_path', async () => {
    const repo = { ...testRepo('/does/not/exist'), runner_paths: { runner: box.remote } };
    await expect(trees.prepare(input({ repo }))).resolves.toMatchObject({ remoteUrl: box.remote });
  });

  test('the next attempt continues the branch and keeps uncommitted work', async () => {
    const first = await trees.prepare(input());
    commitFile(first.workdir, 'a.txt', 'a');
    writeFileSync(join(first.workdir, 'offen.txt'), 'offen');
    trees.release(first.workdir);

    const second = await trees.prepare(
      input({ attempt: 2, card: { ...testCard, branch: first.branch } }),
    );
    expect(existsSync(first.workdir)).toBe(false);
    expect(second.branch).toBe(first.branch);
    expect(readFileSync(join(second.workdir, 'a.txt'), 'utf8')).toBe('a');
    expect(readFileSync(join(second.workdir, 'offen.txt'), 'utf8')).toBe('offen');
  });

  test('takes over commits pushed to the branch by others', async () => {
    git(box.seed, 'checkout', '--quiet', '-b', 'feature/x');
    commitFile(box.seed, 'von-anderen.txt', 'x');
    git(box.seed, 'push', '--quiet', 'origin', 'feature/x');
    const ws = await trees.prepare(input({ card: { ...testCard, branch: 'feature/x' } }));
    expect(existsSync(join(ws.workdir, 'von-anderen.txt'))).toBe(true);
  });

  test('removes only stale worktrees and keeps their open changes on the branch', async () => {
    const ws = await trees.prepare(input());
    writeFileSync(join(ws.workdir, 'offen.txt'), 'offen');
    const future = Date.now() + 60_000;

    expect(await trees.removeStale(future)).toEqual([]);
    trees.release(ws.workdir);
    expect(await trees.removeStale(Date.now() - 60_000)).toEqual([]);

    expect(await trees.removeStale(future)).toEqual([ws.workdir]);
    expect(existsSync(ws.workdir)).toBe(false);
    expect(git(ws.mirror, 'show', `${ws.branch}:offen.txt`)).toBe('offen');
  });

  test('keeps a stale worktree with a detached HEAD', async () => {
    const ws = await trees.prepare(input());
    git(ws.workdir, 'checkout', '--quiet', '--detach');
    trees.release(ws.workdir);
    expect(await trees.removeStale(Date.now() + 60_000)).toEqual([]);
    expect(existsSync(ws.workdir)).toBe(true);
  });

  test('refuses the default branch and a branch in use', async () => {
    await expect(trees.prepare(input({ card: { ...testCard, branch: 'main' } }))).rejects.toThrow(
      'Standard-Branch',
    );
    const first = await trees.prepare(input());
    await expect(
      trees.prepare(input({ attempt: 2, card: { ...testCard, branch: first.branch } })),
    ).rejects.toThrow('benutzt');
  });

  test('remove deletes only folders of the runner', async () => {
    const ws = await trees.prepare(input());
    await expect(trees.remove(ws.mirror, box.seed)).rejects.toThrow('unangetastet');
    await trees.remove(ws.mirror, ws.workdir);
    expect(existsSync(ws.workdir)).toBe(false);
  });

  test('uses the project branch prefix', () => {
    const project = { ...testProject, defaults: { branch_prefix: 'agent/' } };
    expect(branchName(project, { ...testCard, title: '!!!' })).toBe('agent/demo-1');
  });

  test('the token goes to the environment and only to its host', () => {
    const env = authEnv('https://github.com/a/b.git', 'tok123456');
    expect(env.GIT_CONFIG_KEY_0).toBe('http.https://github.com/.extraheader');
    expect(env.GIT_CONFIG_VALUE_0).not.toContain('tok123456');
    expect(authEnv('/local/path', 'tok123456')).toEqual({});
  });
});

describe('worktree lock', () => {
  test('a second prepare for the same worktree fails, release frees it', async () => {
    const ws = await trees.prepare(input({ runId: 'run-a' }));
    expect(existsSync(join(box.root, 'data', 'locks', 'DEMO-1-1.lock'))).toBe(true);
    // A second Worktrees on the same data folder (another runner process) is locked out too.
    const other = new Worktrees(join(box.root, 'data'));
    await expect(other.prepare(input({ runId: 'run-b' }))).rejects.toThrow(/run-a/);
    trees.release(ws.workdir);
    expect(existsSync(join(box.root, 'data', 'locks', 'DEMO-1-1.lock'))).toBe(false);
    await other.prepare(input({ runId: 'run-b' }));
  });
});

describe('space (HL-9)', () => {
  test('listFinished names only worktrees without a run, removeFinished keeps open changes', async () => {
    const ws = await trees.prepare(input());
    writeFileSync(join(ws.workdir, 'offen.txt'), 'offen');
    expect(await trees.listFinished()).toEqual([]);

    trees.release(ws.workdir);
    const [item] = await trees.listFinished();
    expect(item).toMatchObject({ workdir: ws.workdir, mirror: ws.mirror });
    expect(await trees.removeFinished(item!)).toBe(true);
    expect(existsSync(ws.workdir)).toBe(false);
    expect(git(ws.mirror, 'show', `${ws.branch}:offen.txt`)).toBe('offen');
  });

  test('removeFinished refuses a worktree that is in use again', async () => {
    const ws = await trees.prepare(input());
    trees.release(ws.workdir);
    const [item] = await trees.listFinished();
    const again = await trees.prepare(input({ card: { ...testCard, branch: ws.branch } }));
    expect(again.workdir).toBe(ws.workdir);
    expect(await trees.removeFinished(item!)).toBe(false);
    expect(existsSync(ws.workdir)).toBe(true);
  });

  test('an unused mirror is removed by age, one with a worktree or an unpushed branch never', async () => {
    const ws = await trees.prepare(input());
    // A worktree exists: not idle.
    expect(await trees.listIdleMirrors()).toEqual([]);

    // Open changes are kept on the branch by removing the worktree; that branch is not pushed.
    commitFile(ws.workdir, 'lokal.txt', 'l');
    trees.release(ws.workdir);
    await trees.removeFinished((await trees.listFinished())[0]!);
    expect(await trees.listIdleMirrors()).toEqual([]);
    expect(await trees.removeMirror({ mirror: ws.mirror, mtimeMs: 0 })).toBe(false);
    expect(existsSync(ws.mirror)).toBe(true);
  });

  test('a mirror without worktree and local work is idle and removed once old enough', async () => {
    const ws = await trees.prepare(input());
    trees.release(ws.workdir);
    await trees.removeFinished((await trees.listFinished())[0]!);
    // The branch of the run equals the default branch's commit, which the remote contains.
    const [idle] = await trees.listIdleMirrors();
    expect(idle?.mirror).toBe(ws.mirror);

    // Used just now: stays when the cut-off lies before its last use.
    expect(await trees.removeMirror(idle!, Date.now() - 60_000)).toBe(false);
    const old = new Date(Date.now() - 90 * 24 * 60 * 60_000);
    utimesSync(ws.mirror, old, old);
    const [aged] = await trees.listIdleMirrors();
    expect(aged!.mtimeMs).toBeLessThan(Date.now() - 80 * 24 * 60 * 60_000);
    expect(await trees.removeMirror(aged!, Date.now() - 60 * 24 * 60 * 60_000)).toBe(true);
    expect(existsSync(ws.mirror)).toBe(false);
    // The data folder's `repos` stays.
    expect(existsSync(join(box.root, 'data', 'repos'))).toBe(true);
  });

  test('preparing again touches the mirror so it counts as used', async () => {
    const ws = await trees.prepare(input());
    const old = new Date(Date.now() - 90 * 24 * 60 * 60_000);
    utimesSync(ws.mirror, old, old);
    trees.release(ws.workdir);
    await trees.prepare(input({ attempt: 2 }));
    const { statSync } = await import('node:fs');
    expect(statSync(ws.mirror).mtimeMs).toBeGreaterThan(Date.now() - 60_000);
  });

  test('maintain packs refs and runs gc for every mirror', async () => {
    const ws = await trees.prepare(input());
    expect(await trees.maintain()).toBe(1);
    expect(existsSync(join(ws.mirror, 'packed-refs'))).toBe(true);
  });
});
