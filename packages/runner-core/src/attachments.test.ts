/** The files of a card in a work folder: nothing is followed, nothing reaches a commit. */
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { RunAttachment } from '@runlane/shared/attachments';
import {
  ATTACHMENT_FOLDER,
  finishAllStaged,
  finishStaged,
  stageAttachments,
} from './attachments.ts';
import { commitFile, createSandbox, git, type Sandbox } from './testing/git.ts';

let box: Sandbox;
let data: string;
let work: string;

beforeEach(() => {
  box = createSandbox();
  data = join(box.root, 'data');
  work = join(box.root, 'work');
  git(box.seed, 'worktree', 'add', '--quiet', '-b', 'lauf', work);
});
afterEach(() => box.remove());

const content = Buffer.from('geheimer Inhalt\n');
const file = (name: string, patch: Partial<RunAttachment> = {}): RunAttachment => ({
  id: name,
  name,
  mime_type: 'text/plain',
  size: content.length,
  sha256: createHash('sha256').update(content).digest('hex'),
  ...patch,
});

const warnings: string[] = [];
const stage = (files: RunAttachment[], download = async () => content) =>
  stageAttachments({
    dataDir: data,
    workdir: work,
    branch: 'lauf',
    files,
    download,
    warn: (message) => warnings.push(message),
  });

/** Every path any commit of the branch has ever held. */
const history = () => git(work, 'log', '--name-only', '--format=', 'lauf');

test('writes cleaned names inside the folder and checks the checksum', async () => {
  warnings.length = 0;
  const paths = await stage([
    file('../../x.png'),
    file('x.png'),
    file('.gitignore'),
    file('falsch.txt', { sha256: '0'.repeat(64) }),
  ]);
  expect(paths).toEqual([
    `${ATTACHMENT_FOLDER}/x.png`,
    `${ATTACHMENT_FOLDER}/2-x.png`,
    `${ATTACHMENT_FOLDER}/gitignore`,
  ]);
  expect(warnings).toEqual([expect.stringContaining('Prüfsumme')]);
  expect(existsSync(join(box.root, 'x.png'))).toBe(false);
  expect(git(work, 'status', '--porcelain')).toBe('');
  await finishStaged(data, work);
  expect(existsSync(join(work, ATTACHMENT_FOLDER))).toBe(false);
});

test('a symlink the repository holds under that name is neither followed nor removed', async () => {
  const outside = join(box.root, 'aussen');
  mkdirSync(outside);
  symlinkSync(outside, join(work, ATTACHMENT_FOLDER));
  git(work, 'add', ATTACHMENT_FOLDER);
  git(work, 'commit', '--quiet', '-m', 'link');
  const [path] = await stage([file('a.txt')]);
  expect(path).toMatch(/^\.runlane-attachments-[0-9a-f]{8}\/a\.txt$/);
  expect(readdirSync(outside)).toEqual([]);
  expect(git(work, 'status', '--porcelain')).toBe('');
  await finishStaged(data, work);
  expect(readlinkSync(join(work, ATTACHMENT_FOLDER))).toBe(outside);
  expect(git(work, 'status', '--porcelain')).toBe('');
});

test('a symlink the agent put in place of the folder is removed, its target stays', async () => {
  const outside = join(box.root, 'aussen');
  mkdirSync(outside);
  writeFileSync(join(outside, 'bleibt'), 'x');
  await stage([file('a.txt')]);
  rmSync(join(work, ATTACHMENT_FOLDER), { recursive: true });
  symlinkSync(outside, join(work, ATTACHMENT_FOLDER));
  await finishStaged(data, work);
  expect(existsSync(join(work, ATTACHMENT_FOLDER))).toBe(false);
  expect(readFileSync(join(outside, 'bleibt'), 'utf8')).toBe('x');
});

test('files the agent committed anyway are taken out of the history, its work stays', async () => {
  const start = git(work, 'rev-parse', 'HEAD');
  await stage([file('a.txt')]);
  git(work, 'add', '--force', `${ATTACHMENT_FOLDER}/a.txt`);
  git(work, 'commit', '--quiet', '-m', 'mit Anhang');
  commitFile(work, 'arbeit.txt', 'fertig\n');
  rmSync(join(work, ATTACHMENT_FOLDER), { recursive: true });
  git(work, 'commit', '--quiet', '-am', 'wieder weg');
  await finishStaged(data, work);
  expect(history()).not.toContain('runlane-attachments');
  expect(history()).toContain('arbeit.txt');
  expect(git(work, 'rev-parse', 'HEAD~1')).toBe(start);
  expect(git(work, 'status', '--porcelain')).toBe('');
});

test('an open merge keeps its second parent', async () => {
  commitFile(box.seed, 'main.txt', 'neu\n');
  commitFile(work, 'eigen.txt', 'eigen\n');
  const start = git(work, 'rev-parse', 'HEAD');
  const target = git(box.seed, 'rev-parse', 'main');
  git(work, 'merge', '--no-commit', '--no-ff', 'main');
  await stage([file('a.txt')]);
  git(work, 'add', '--force', `${ATTACHMENT_FOLDER}/a.txt`);
  git(work, 'commit', '--quiet', '-m', 'Merge mit Anhang');
  await finishStaged(data, work);
  expect(git(work, 'log', '-1', '--format=%P')).toBe(`${start} ${target}`);
  expect(git(work, 'show', '--name-only', '--format=', 'HEAD:')).not.toContain('runlane');
});

test('after a crash the next start cleans up, also without the ignore file', async () => {
  await stage([file('a.txt')]);
  // The agent removed the protection and committed everything; then the runner died.
  rmSync(join(work, ATTACHMENT_FOLDER, '.gitignore'));
  appendFileSync(join(work, 'README.md'), 'mehr\n');
  git(work, 'add', '--all');
  git(work, 'commit', '--quiet', '-m', 'alles');
  await finishAllStaged(data, (message) => {
    throw new Error(message);
  });
  expect(existsSync(join(work, ATTACHMENT_FOLDER))).toBe(false);
  expect(history()).not.toContain('runlane-attachments');
  expect(git(work, 'show', 'HEAD:README.md')).toContain('mehr');
});
