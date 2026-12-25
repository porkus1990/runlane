/**
 * Reads the changes of a run for the review in the web app.
 *
 * The agent controls the repository content, the file names, the configuration of the mirror and
 * the global git configuration of the machine. None of it may run a program here: the diff is made
 * in a fresh repository that only borrows the objects of the mirror, without system, global or
 * attribute configuration, and with external diff and text conversion switched off.
 */
import { renderSystemText, type SystemText } from '@runlane/shared';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clipLine,
  DIFF_LIMITS,
  lineRedactor,
  type DiffFile,
  type DiffHunk,
  type RunDiff,
} from '@runlane/shared/run-diff';
import { agentEnv } from './env.ts';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const TIMEOUT_MS = 5 * 60_000;
/** Limit for the file listings; more than this is not a change anyone reviews. */
const MAX_LISTING = 32 * 1024 * 1024;
/** Room below the upload limit for the envelope around the diff. */
const BUDGET = DIFF_LIMITS.bytes - 100 * 1024;

const DIFF = [
  'diff',
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
  '--find-renames',
  '--submodule=short',
  '--ignore-submodules=none',
];

function diffEnv(): Record<string, string> {
  return {
    // Drops every inherited `GIT_*` variable.
    ...agentEnv(process.env),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ATTR_NOSYSTEM: '1',
    // A missing object must never be fetched: that would run what the configuration names.
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
}

const CONFIG = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.attributesFile=/dev/null',
  '-c',
  `core.bigFileThreshold=${DIFF_LIMITS.fileBytes}`,
];

/**
 * Runs git and hands over stdout in chunks; `onData` returning `false` ends it early. Unlike
 * `exec` nothing is cut off silently.
 */
function stream(
  cwd: string,
  args: string[],
  signal: AbortSignal,
  onData: (chunk: Buffer) => boolean | void,
  input?: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn('git', [...CONFIG, ...args], {
      cwd,
      env: diffEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      signal,
      timeout: TIMEOUT_MS,
      killSignal: 'SIGKILL',
    });
    let stderr = '';
    let enough = false;
    let failure: Error | null = null;
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr = (stderr + d).slice(-2000)));
    child.stdout.on('data', (chunk: Buffer) => {
      if (enough || failure) return;
      try {
        if (onData(chunk) === false) enough = true;
      } catch (error) {
        failure = error as Error;
      }
      if (enough || failure) child.kill('SIGKILL');
    });
    child.on('error', (error) => (failure ??= error));
    child.on('close', (code) => {
      if (failure) reject(failure);
      else if (code !== 0 && !enough) reject(new Error(`git ${args[0]}: ${stderr.trim()}`));
      else resolve();
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function output(cwd: string, args: string[], signal: AbortSignal, input?: string) {
  const chunks: Buffer[] = [];
  let size = 0;
  await stream(
    cwd,
    args,
    signal,
    (chunk) => {
      size += chunk.length;
      if (size > MAX_LISTING) throw new Error('Zu viele Änderungen.');
      chunks.push(chunk);
    },
    input,
  );
  return Buffer.concat(chunks).toString('utf8');
}

interface Entry {
  file: DiffFile;
  /** Blob ids of both sides. */
  blobs: string[];
  /** A change of type appears as two sections in the patch. */
  sections: number;
}

const STATUS: Record<string, DiffFile['status']> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'type_changed',
};

/** `--raw -z` and `--numstat -z`: names come unquoted and exactly as stored. */
function listFiles(raw: string, numstat: string): Entry[] {
  const fields = raw.split('\0');
  const entries: Entry[] = [];
  for (let i = 0; i + 1 < fields.length;) {
    const [, , before = '', after = '', letter = ''] = fields[i++]!.slice(1).split(' ');
    const status = STATUS[letter[0]!] ?? 'modified';
    const first = fields[i++]!;
    const moved = status === 'renamed' || status === 'copied';
    const path = moved ? fields[i++]! : first;
    entries.push({
      file: {
        path,
        ...(moved ? { old_path: first } : {}),
        status,
        additions: 0,
        deletions: 0,
        hunks: [],
      },
      blobs: [before, after].filter((sha) => !/^0+$/.test(sha)),
      sections: status === 'type_changed' ? 2 : 1,
    });
  }
  const counts = numstat.split('\0');
  let at = 0;
  for (let i = 0; i < counts.length - 1 && at < entries.length; i++, at++) {
    const [added, removed, path] = counts[i]!.split('\t');
    // A rename has an empty name here and both names in the next two fields.
    if (path === '') i += 2;
    const { file } = entries[at]!;
    if (added === '-') file.binary = true;
    else {
      file.additions = Number(added);
      file.deletions = Number(removed);
    }
  }
  return entries;
}

async function markLarge(repo: string, entries: Entry[], signal: AbortSignal): Promise<void> {
  const binaries = entries.filter((e) => e.file.binary);
  const blobs = [...new Set(binaries.flatMap((e) => e.blobs))];
  if (!blobs.length) return;
  const answer = await output(
    repo,
    ['cat-file', '--batch-check=%(objectname) %(objectsize)'],
    signal,
    blobs.join('\n') + '\n',
  );
  const sizes = new Map(answer.split('\n').map((l) => l.split(' ') as [string, string]));
  for (const { file, blobs: own } of binaries) {
    if (own.some((sha) => Number(sizes.get(sha)) > DIFF_LIMITS.fileBytes)) {
      delete file.binary;
      file.omitted = 'too_large';
    }
  }
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value)) + 1;

/** Fills in the hunks from the patch, as long as the budget lasts. */
async function readPatch(
  repo: string,
  args: string[],
  entries: Entry[],
  room: number,
  redact: (text: string) => string,
  signal: AbortSignal,
): Promise<void> {
  let index = -1;
  let sectionsLeft = 0;
  let hunk: DiffHunk | null = null;
  let used = 0;
  let spent = 0;
  let clean = lineRedactor(redact);

  const line = (text: string): boolean => {
    if (text.startsWith('diff --git ')) {
      hunk = null;
      if (sectionsLeft === 0) {
        room -= spent;
        spent = 0;
        used = 0;
        index++;
        if (index >= entries.length) return false;
        sectionsLeft = entries[index]!.sections;
        clean = lineRedactor(redact);
      }
      sectionsLeft--;
      return true;
    }
    const file = entries[index]?.file;
    if (!file || file.omitted) return true;
    const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(text);
    if (start) {
      hunk = {
        old_start: Number(start[1]),
        new_start: Number(start[2]),
        header: redact(start[3]!).slice(0, 200),
        lines: [],
      };
      used += bytes(hunk);
      file.hunks.push(hunk);
    } else if (hunk && /^[ +-]/.test(text)) {
      const content = text.slice(1).replace(/\r$/, '');
      const value = text[0] + clipLine(clean(content));
      used += bytes(value);
      hunk.lines.push(value);
    }
    spent = used;
    if (used > room) {
      file.hunks = [];
      file.omitted = 'limit';
      spent = used = 0;
      hunk = null;
    }
    return true;
  };

  // Split at `\n` only: a lone `\r` inside a line must not start a new one.
  let rest: Buffer[] = [];
  await stream(repo, args, signal, (chunk) => {
    let from = 0;
    for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) {
      rest.push(chunk.subarray(from, at));
      const text = Buffer.concat(rest).toString('utf8');
      rest = [];
      from = at + 1;
      if (!line(text)) return false;
    }
    rest.push(chunk.subarray(from));
  });
}

export interface DiffInput {
  /** The bare mirror (or the repository of a new project) with the objects. */
  mirror: string;
  /** Commit the branch started from; `null`: compare against nothing (first commit). */
  base: string | null;
  head: string;
  redact: (text: string) => string;
  signal: AbortSignal;
}

export async function collectRunDiff(input: DiffInput): Promise<Omit<RunDiff, 'mergeable'>> {
  const { mirror, signal, redact } = input;
  const commit = async (ref: string) =>
    (
      await output(mirror, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], signal)
    ).trim();
  const head = await commit(input.head);
  const base = input.base === null ? null : await commit(input.base);

  const dir = await mkdtemp(join(tmpdir(), 'rl-diff-'));
  try {
    const repo = join(dir, 'repo.git');
    await mkdir(join(dir, 'template'));
    await output(
      dir,
      ['init', '--bare', '--quiet', `--template=${join(dir, 'template')}`, repo],
      signal,
    );
    await mkdir(join(repo, 'objects', 'info'), { recursive: true });
    await writeFile(join(repo, 'objects', 'info', 'alternates'), `${join(mirror, 'objects')}\n`);
    const from = base
      ? (await output(repo, ['merge-base', base, head], signal)).trim()
      : EMPTY_TREE;
    const range = [from, head, '--'];
    const all = listFiles(
      await output(repo, [...DIFF, '--raw', '-z', '--no-abbrev', ...range], signal),
      await output(repo, [...DIFF, '--numstat', '-z', ...range], signal),
    );

    // Names are agent text too, and they count against the size of the upload.
    let room = BUDGET;
    const entries: Entry[] = [];
    for (const entry of all.slice(0, DIFF_LIMITS.files)) {
      const { file } = entry;
      if (file.path.length > 4096 || (file.old_path?.length ?? 0) > 4096) break;
      file.path = redact(file.path).slice(0, 4096);
      if (file.old_path) file.old_path = redact(file.old_path).slice(0, 4096);
      const size = bytes({ ...file, omitted: 'too_large' });
      if (size > room) break;
      room -= size;
      entries.push(entry);
    }
    await markLarge(repo, entries, signal);
    await readPatch(
      repo,
      [...DIFF, '--patch', '--unified=3', ...range],
      entries,
      room,
      redact,
      signal,
    );
    return { files: entries.map((e) => e.file), more: all.length - entries.length };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface ShareDiffInput extends Omit<DiffInput, 'redact'> {
  redact?: ((text: string) => string) | undefined;
  mergeable: boolean;
  upload: ((diff: RunDiff) => Promise<void>) | undefined;
  log: (message: string, level: 'warn', text?: SystemText) => void;
}

/** Reads and uploads the changes. A failure is a warning, never a failed run. */
export async function shareRunDiff(input: ShareDiffInput): Promise<void> {
  if (!input.upload) return;
  try {
    const diff = await collectRunDiff({ ...input, redact: input.redact ?? ((text) => text) });
    await input.upload({ ...diff, mergeable: input.mergeable });
  } catch (error) {
    input.signal.throwIfAborted();
    const text: SystemText = {
      code: 'log.diff_upload_failed',
      params: { message: (error as Error).message },
    };
    input.log(renderSystemText('de', text), 'warn', text);
  }
}
