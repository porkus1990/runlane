/**
 * The files of a card inside the work folder of a run.
 *
 * The repository and the agent control that folder, so: the target is a directory this run creates
 * itself (nothing that already exists there is followed or overwritten, symlinks included), every
 * file is created exclusively, and names are cleaned here again, whatever the server sent.
 *
 * The files must never reach a commit: a `.gitignore` inside the folder hides them, the folder is
 * removed when the agent has ended, and commits that took them along anyway are replaced. A marker
 * outside the work folder remembers this, so it also happens after a crash, before the next run on
 * the branch.
 */
import { renderSystemText, SystemError, type SystemText } from '@runlane/shared';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { cleanFileName, type RunAttachment } from '@runlane/shared/attachments';
import { z } from 'zod';
import { agentEnv } from './env.ts';
import { exec } from './process.ts';
import { worktreeLocked } from './worktree-lock.ts';

export const ATTACHMENT_FOLDER = '.runlane-attachments';
const MARKERS = 'attachments-staged';

const markerSchema = z.strictObject({
  workdir: z.string(),
  dir: z.string().regex(/^\.runlane-attachments(-[0-9a-f]{8})?$/),
  /** Branch of the run; empty for a detached review checkout. */
  branch: z.string(),
  /** Commit before the agent; `null` in a repository without one. */
  start: z.string().nullable(),
  /** Commit of a merge that was still open then. */
  merge: z.string().nullable(),
});
type Marker = z.infer<typeof markerSchema>;

const markerPath = (dataDir: string, workdir: string) =>
  join(dataDir, MARKERS, `${basename(workdir)}.json`);

const CONFIG = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'user.name=Runlane',
  '-c',
  'user.email=runlane@localhost',
];

/** The output, or `null` if git says no. Runs without any secret in the environment. */
async function ask(cwd: string, args: string[], extra: Record<string, string> = {}) {
  const found = await exec('git', [...CONFIG, ...args], {
    cwd,
    env: { ...agentEnv(process.env), ...extra },
    timeoutMs: 15 * 60_000,
  });
  return found.code === 0 ? found.stdout.trim() : null;
}

async function git(cwd: string, args: string[], extra: Record<string, string> = {}) {
  const result = await ask(cwd, args, extra);
  if (result === null) throw new SystemError('log.git_failed', { command: args[0]!, output: '' });
  return result;
}

const verify = (cwd: string, ref: string) =>
  ask(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);

const taken = async (workdir: string, name: string) =>
  (await lstat(join(workdir, name)).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT',
  )) || !!(await ask(workdir, ['ls-files', '--', name]));

async function readMarker(dataDir: string, workdir: string): Promise<Marker | null> {
  const text = await readFile(markerPath(dataDir, workdir), 'utf8').catch(() => null);
  if (text === null) return null;
  return markerSchema.parse(JSON.parse(text));
}

export interface StageInput {
  dataDir: string;
  workdir: string;
  branch: string;
  files: readonly RunAttachment[];
  download: (file: RunAttachment) => Promise<Buffer>;
  warn: (message: string, text?: SystemText) => void;
}

/** A name that is free in this folder; the server's name is only a suggestion. */
function localName(given: string, used: Set<string>): string {
  const clean = cleanFileName(given) || 'datei';
  let name = clean;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${i}-${clean}`;
  used.add(name.toLowerCase());
  return name;
}

/** Puts the files into the work folder; returns their paths relative to it. */
export async function stageAttachments(input: StageInput): Promise<string[]> {
  const { dataDir, workdir, branch } = input;
  await finishStaged(dataDir, workdir);
  const loaded: { name: string; data: Buffer }[] = [];
  const used = new Set(['.gitignore']);
  for (const file of input.files) {
    try {
      const data = await input.download(file);
      const sha256 = createHash('sha256').update(data).digest('hex');
      if (data.length !== file.size || sha256 !== file.sha256) {
        throw new SystemError('log.checksum');
      }
      loaded.push({ name: localName(file.name, used), data });
    } catch (error) {
      const text: SystemText = {
        code: 'log.attachment_missing',
        params: { name: cleanFileName(file.name), message: (error as Error).message },
      };
      input.warn(renderSystemText('de', text), text);
    }
  }
  if (!loaded.length) return [];
  const dir = (await taken(workdir, ATTACHMENT_FOLDER))
    ? `${ATTACHMENT_FOLDER}-${randomBytes(4).toString('hex')}`
    : ATTACHMENT_FOLDER;
  const marker: Marker = {
    workdir,
    dir,
    branch,
    start: await verify(workdir, 'HEAD'),
    merge: await verify(workdir, 'MERGE_HEAD'),
  };
  await mkdir(join(dataDir, MARKERS), { recursive: true, mode: 0o700 });
  await writeFile(markerPath(dataDir, workdir), JSON.stringify(marker), { mode: 0o600 });
  // Not recursive: fails if anything has appeared under this name meanwhile.
  await mkdir(join(workdir, dir), { mode: 0o700 });
  const create = (name: string, data: Buffer | string) =>
    writeFile(join(workdir, dir, name), data, { mode: 0o600, flag: 'wx' });
  await create('.gitignore', '*\n');
  for (const { name, data } of loaded) await create(name, data);
  return loaded.map(({ name }) => `${dir}/${name}`);
}

/** Removes the folder; a symlink put in its place is removed, not followed. */
export async function removeStagedFiles(dataDir: string, workdir: string): Promise<void> {
  const marker = await readMarker(dataDir, workdir);
  if (marker) await rm(join(workdir, marker.dir), { recursive: true, force: true });
}

/** Replaces the commits of the run by one without the folder, if any of them holds it. */
async function dropFromCommits(dataDir: string, workdir: string, marker: Marker): Promise<void> {
  const { dir, start } = marker;
  const ref = marker.branch ? `refs/heads/${marker.branch}` : 'HEAD';
  if (!(await verify(workdir, ref))) return;
  const range = start ? `${start}..${ref}` : ref;
  if ((await git(workdir, ['rev-list', '--full-history', range, '--', dir])) === '') return;
  const index = { GIT_INDEX_FILE: `${markerPath(dataDir, workdir)}.index` };
  const unstage = ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', dir];
  try {
    await git(workdir, ['read-tree', ref], index);
    await git(workdir, unstage, index);
    const tree = await git(workdir, ['write-tree'], index);
    const parents = start ? [start] : [];
    const { merge } = marker;
    if (merge && (await ask(workdir, ['merge-base', '--is-ancestor', merge, ref])) !== null) {
      parents.push(merge);
    }
    const commit = await git(workdir, [
      'commit-tree',
      tree,
      ...parents.flatMap((parent) => ['-p', parent]),
      '-m',
      'Runlane: Änderungen aus dem Lauf, ohne Anhänge',
    ]);
    await git(workdir, ['update-ref', ref, commit]);
    await git(workdir, unstage);
  } finally {
    await rm(index.GIT_INDEX_FILE, { force: true });
  }
}

/**
 * Removes the folder and takes it out of the commits since it was created; nothing to do without a
 * marker. Throws if that is not possible: then nothing of the branch may be published.
 */
export async function finishStaged(dataDir: string, workdir: string): Promise<void> {
  const marker = await readMarker(dataDir, workdir);
  if (!marker) return;
  if (await lstat(workdir).catch(() => null)) {
    await removeStagedFiles(dataDir, workdir);
    await dropFromCommits(dataDir, workdir, marker);
  }
  await rm(markerPath(dataDir, workdir), { force: true });
}

/** After a restart: the folders of runs that were cut off. */
export async function finishAllStaged(
  dataDir: string,
  warn: (message: string) => void,
): Promise<void> {
  const names = await readdir(join(dataDir, MARKERS)).catch(() => []);
  for (const file of names.filter((name) => name.endsWith('.json'))) {
    const name = file.slice(0, -'.json'.length);
    if (worktreeLocked(dataDir, name)) continue;
    try {
      const text = await readFile(join(dataDir, MARKERS, file), 'utf8');
      await finishStaged(dataDir, markerSchema.parse(JSON.parse(text)).workdir);
    } catch (error) {
      warn(`Anhänge von ${name} nicht aufgeräumt: ${(error as Error).message}`);
    }
  }
}
