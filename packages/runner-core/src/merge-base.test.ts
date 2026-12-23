/** P4-7: a rework starts on the current target branch. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  commitFile,
  createSandbox,
  git,
  testCard,
  testProject,
  testRepo,
  type Sandbox,
} from './testing/git.ts';
import { Worktrees } from './worktrees.ts';

let box: Sandbox;
beforeEach(() => {
  box = createSandbox();
});
afterEach(() => {
  box.remove();
});

async function reworkWorkspace(mainFile: string) {
  const worktrees = new Worktrees(join(box.root, 'runner'));
  const input = {
    repo: testRepo(box.remote),
    project: testProject,
    card: testCard,
    attempt: 1,
    runnerId: 'r',
  };
  const first = await worktrees.prepare(input);
  commitFile(first.workdir, 'a.txt', 'Karte\n');
  worktrees.release(first.workdir);
  commitFile(box.seed, mainFile, 'Haupt\n');
  git(box.seed, 'push', '--quiet', 'origin', 'main');
  const workspace = await worktrees.prepare({ ...input, attempt: 2 });
  return { worktrees, input, workspace };
}

test('a clean merge brings the target branch in without rewriting history', async () => {
  const { worktrees, workspace } = await reworkWorkspace('b.txt');
  expect(await worktrees.mergeDefault(workspace)).toEqual({ conflicts: [] });
  expect(readFileSync(join(workspace.workdir, 'b.txt'), 'utf8')).toBe('Haupt\n');
  expect(git(workspace.workdir, 'log', '--merges', '--oneline').trim()).not.toBe('');
  expect(await worktrees.mergeDefault(workspace)).toBeNull();
});

test('a resolved conflict is committed', async () => {
  const { worktrees, workspace } = await reworkWorkspace('a.txt');
  expect(await worktrees.mergeDefault(workspace)).toEqual({ conflicts: ['a.txt'] });
  writeFileSync(join(workspace.workdir, 'a.txt'), 'Karte\nHaupt\n');
  expect(await worktrees.concludeMerge(workspace.workdir)).toBe('merged');
  expect(git(workspace.workdir, 'status', '--porcelain')).toBe('');
});

test('an unresolved merge loses nothing and leaves no markers on the branch', async () => {
  const { worktrees, input, workspace } = await reworkWorkspace('a.txt');
  await worktrees.mergeDefault(workspace);
  writeFileSync(join(workspace.workdir, 'halb.txt'), 'angefangen\n');
  git(workspace.workdir, 'add', '--all');
  worktrees.release(workspace.workdir);
  // The next attempt retires the old worktree.
  const next = await worktrees.prepare({ ...input, attempt: 3 });
  expect(readFileSync(join(next.workdir, 'a.txt'), 'utf8')).toBe('Karte\n');
  const rescue = git(
    next.mirror,
    'for-each-ref',
    '--format=%(refname)',
    'refs/heads/runlane-rescue',
  ).trim();
  expect(git(next.mirror, 'show', `${rescue}:halb.txt`)).toBe('angefangen');
  expect(git(next.mirror, 'show', `${rescue}:a.txt`)).toContain('<<<<<<<');
});

test('worktrees of done cards go, their changes stay on the branch; gc runs', async () => {
  const { worktrees, workspace } = await reworkWorkspace('b.txt');
  writeFileSync(join(workspace.workdir, 'offen.txt'), 'x\n');
  worktrees.release(workspace.workdir);
  const card = { slug: testProject.slug, number: testCard.number };
  expect(await worktrees.removeRetired([{ ...card, number: card.number + 1 }])).toEqual([]);
  expect(await worktrees.removeRetired([card])).toEqual([workspace.workdir]);
  expect(git(workspace.mirror, 'show', `${workspace.branch}:offen.txt`)).toBe('x');
  expect(await worktrees.maintain()).toBe(1);
  expect(existsSync(join(workspace.mirror, 'runlane-gc'))).toBe(true);
});
