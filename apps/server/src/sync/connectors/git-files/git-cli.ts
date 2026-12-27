/**
 * Git access of the `git-files` connector over the `git` program (SY-7), the same way the runner does it
 * (`packages/runner-core/src/worktrees.ts`): a bare mirror in the data folder, no working tree, nothing of the
 * repository is ever checked out or executed, `GIT_TERMINAL_PROMPT=0`, the token only through the environment of
 * the single process (never in a URL, argument, config file or log). Commits are built with plumbing commands
 * (`hash-object`, temporary index, `write-tree`, `commit-tree`), so no hook runs. Pushes never force.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createHostedProvider, parseBaseUrl, type GitProvider } from '@runlane/providers';
import { authEnv, gitEnv } from '@runlane/runner-core';
import { SyncError } from '@runlane/sync-sdk';
import type {
  BranchTip,
  CommitInput,
  GitFilesRemote,
  GitFilesRemoteFactory,
  PullRequestPort,
  RemotePurpose,
  TreeFile,
} from './remote.ts';

const NETWORK_TIMEOUT_MS = 2 * 60_000;
const LOCAL_TIMEOUT_MS = 30_000;
const MAX_OUTPUT = 256 * 1024 * 1024;

interface GitResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

function runGit(
  args: string[],
  options: {
    cwd: string;
    env: Record<string, string | undefined>;
    signal: AbortSignal;
    timeoutMs: number;
    input?: string | Buffer;
  },
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    if (options.signal.aborted) return reject(new SyncError('transient', 'Request aborted.'));
    const child = spawn('git', args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    let size = 0;
    let err = '';
    let failure: SyncError | null = null;
    const stop = (error: SyncError) => {
      failure ??= error;
      child.kill('SIGKILL');
    };
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT)
        stop(new SyncError('permanent', 'The repository answer is too large.'));
      else out.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      err = (err + chunk.toString('utf8')).slice(-8192);
    });
    const onAbort = () => stop(new SyncError('transient', 'Request aborted.'));
    options.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(
      () => stop(new SyncError('transient', 'The repository timed out.')),
      options.timeoutMs,
    );
    child.on('error', () => {
      clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
      reject(new SyncError('permanent', 'git could not be started.'));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
      if (failure) return reject(failure);
      resolve({ code: code ?? 1, stdout: Buffer.concat(out), stderr: err });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input);
  });
}

/** Classifies a failed network command from its (private) error text; the text itself is never passed on. */
function networkFailure(stderr: string): SyncError {
  if (
    /authentication failed|could not read (username|password)|permission denied|\b40[13]\b|access denied/i.test(
      stderr,
    )
  )
    return new SyncError('unauthorized', 'The repository refused the credentials.');
  if (/repository not found|not found|does not appear to be a git repository|\b404\b/i.test(stderr))
    return new SyncError('not_found', 'The repository was not found.');
  if (/\b429\b|rate limit/i.test(stderr))
    return new SyncError('rate_limited', 'The host is throttling requests.', { retryAfterMs: 0 });
  return new SyncError('transient', 'The repository could not be reached.');
}

const locks = new Map<string, Promise<unknown>>();

/** One command at a time per mirror (two pulls of the same repository must not fetch into it at once). */
async function exclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
  const before = locks.get(key) ?? Promise.resolve();
  const run = before.catch(() => undefined).then(task);
  locks.set(key, run);
  try {
    return await run;
  } finally {
    if (locks.get(key) === run) locks.delete(key);
  }
}

export interface GitCliRemoteOptions {
  /** Address of the repository WITHOUT credentials. */
  url: string;
  token: string | null;
  /** Folder of the bare mirror. */
  mirrorDir: string;
  pullRequests: PullRequestPort;
  repo: { owner: string; name: string };
  /** Directory for the mirror's parent; created if missing. */
}

const iso = (seconds: string): string => new Date(Number(seconds.trim()) * 1000).toISOString();

export class GitCliRemote implements GitFilesRemote {
  readonly pullRequests: PullRequestPort;
  readonly repo: { owner: string; name: string };
  #url: string;
  #token: string | null;
  #dir: string;
  #ready: Promise<void> | null = null;

  constructor(options: GitCliRemoteOptions) {
    this.#url = options.url;
    this.#token = options.token;
    this.#dir = options.mirrorDir;
    this.pullRequests = options.pullRequests;
    this.repo = options.repo;
  }

  #env(extra: Record<string, string> = {}, network = false) {
    const auth = network && this.#token ? authEnv(this.#url, this.#token) : {};
    return gitEnv({ GIT_CONFIG_NOSYSTEM: '1', ...auth, ...extra });
  }

  async #git(
    args: string[],
    signal: AbortSignal,
    options: { network?: boolean; input?: string | Buffer; extraEnv?: Record<string, string> } = {},
  ): Promise<GitResult> {
    await this.#init(signal);
    return runGit(args, {
      cwd: this.#dir,
      env: this.#env(options.extraEnv, options.network),
      signal,
      timeoutMs: options.network ? NETWORK_TIMEOUT_MS : LOCAL_TIMEOUT_MS,
      ...(options.input === undefined ? {} : { input: options.input }),
    });
  }

  #init(signal: AbortSignal): Promise<void> {
    this.#ready ??= (async () => {
      await mkdir(this.#dir, { recursive: true, mode: 0o700 });
      const made = await runGit(['init', '--bare', '--quiet', '.'], {
        cwd: this.#dir,
        env: this.#env(),
        signal,
        timeoutMs: LOCAL_TIMEOUT_MS,
      });
      if (made.code !== 0)
        throw new SyncError('permanent', 'The local mirror could not be created.');
    })().catch((error) => {
      this.#ready = null;
      throw error;
    });
    return this.#ready;
  }

  #locked<T>(task: () => Promise<T>): Promise<T> {
    return exclusive(this.#dir, task);
  }

  async #ok(
    args: string[],
    signal: AbortSignal,
    options: { network?: boolean; input?: string | Buffer; extraEnv?: Record<string, string> } = {},
  ): Promise<GitResult> {
    const result = await this.#git(args, signal, options);
    if (result.code !== 0) {
      throw options.network
        ? networkFailure(result.stderr)
        : new SyncError('permanent', 'A git command failed.');
    }
    return result;
  }

  fetchBranch(
    branch: string,
    _purpose: RemotePurpose,
    signal: AbortSignal,
  ): Promise<BranchTip | null> {
    return this.#locked(async () => {
      const ref = `refs/remotes/origin/${branch}`;
      const fetched = await this.#git(
        ['fetch', '--quiet', '--no-tags', '--', this.#url, `+refs/heads/${branch}:${ref}`],
        signal,
        { network: true },
      );
      if (fetched.code !== 0) {
        if (/couldn't find remote ref/i.test(fetched.stderr)) return null;
        throw networkFailure(fetched.stderr);
      }
      const commit = (await this.#ok(['rev-parse', '--verify', `${ref}^{commit}`], signal)).stdout
        .toString('utf8')
        .trim();
      const time = (await this.#ok(['show', '-s', '--format=%ct', commit], signal)).stdout.toString(
        'utf8',
      );
      return { commit, committedAt: iso(time) };
    });
  }

  remoteHead(branch: string, _purpose: RemotePurpose, signal: AbortSignal): Promise<string | null> {
    // Reads only the host's ref list, nothing is written to the mirror: no lock needed.
    // https://git-scm.com/docs/git-ls-remote
    const ref = `refs/heads/${branch}`;
    return this.#ok(['ls-remote', '--quiet', '--', this.#url, ref], signal, {
      network: true,
    }).then((result) => {
      // The pattern also matches longer names that end in it: only the exact ref counts.
      for (const line of result.stdout.toString('utf8').split('\n')) {
        const [commit, name] = line.split('\t');
        if (name === ref && commit && /^[0-9a-f]{40,64}$/.test(commit)) return commit;
      }
      return null;
    });
  }

  async remoteHeads(
    prefix: string,
    _purpose: RemotePurpose,
    signal: AbortSignal,
  ): Promise<Map<string, string>> {
    // https://git-scm.com/docs/git-ls-remote (a pattern is matched with fnmatch against the ref name)
    const result = await this.#ok(
      ['ls-remote', '--quiet', '--', this.#url, `refs/heads/${prefix}*`],
      signal,
      { network: true },
    );
    const heads = new Map<string, string>();
    for (const line of result.stdout.toString('utf8').split('\n')) {
      const [commit, name] = line.split('\t');
      if (name?.startsWith(`refs/heads/${prefix}`) && commit && /^[0-9a-f]{40,64}$/.test(commit))
        heads.set(name.slice('refs/heads/'.length), commit);
    }
    return heads;
  }

  async lastTip(branch: string, signal: AbortSignal): Promise<string | null> {
    const found = await this.#git(
      ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`],
      signal,
    );
    return found.code === 0 ? found.stdout.toString('utf8').trim() : null;
  }

  async mergeBase(a: string, b: string, signal: AbortSignal): Promise<string | null> {
    this.#assertCommit(a);
    this.#assertCommit(b);
    const found = await this.#git(['merge-base', a, b], signal);
    return found.code === 0 ? found.stdout.toString('utf8').trim() : null;
  }

  async listFiles(commit: string, prefix: string, signal: AbortSignal): Promise<TreeFile[]> {
    this.#assertCommit(commit);
    const args = ['ls-tree', '-r', '-l', '-z', commit, ...(prefix ? ['--', prefix] : [])];
    const result = await this.#git(args, signal);
    if (result.code !== 0)
      throw new SyncError('transient', 'The stored commit is not available; retry.');
    const files: TreeFile[] = [];
    for (const entry of result.stdout.toString('utf8').split('\0')) {
      const match = /^(\d+) (\w+) ([0-9a-f]{40,64}) +(\d+|-)\t([\s\S]+)$/.exec(entry);
      if (!match || match[2] !== 'blob') continue;
      files.push({ mode: match[1]!, blob: match[3]!, size: Number(match[4]), path: match[5]! });
    }
    return files;
  }

  async readBlobs(
    blobs: string[],
    maxBytes: number,
    signal: AbortSignal,
  ): Promise<Map<string, string>> {
    const texts = new Map<string, string>();
    const unique = [...new Set(blobs)].filter((b) => /^[0-9a-f]{40,64}$/.test(b));
    if (unique.length === 0) return texts;
    const result = await this.#git(['cat-file', '--batch'], signal, {
      input: `${unique.join('\n')}\n`,
    });
    if (result.code !== 0) throw new SyncError('permanent', 'Files could not be read.');
    const data = result.stdout;
    let at = 0;
    while (at < data.length) {
      const eol = data.indexOf(0x0a, at);
      if (eol < 0) break;
      const header = data.subarray(at, eol).toString('utf8').split(' ');
      at = eol + 1;
      if (header[1] !== 'blob') continue;
      const size = Number(header[2]);
      if (size <= maxBytes) {
        const text = data
          .subarray(at, at + size)
          .toString('utf8')
          .replace(/^\uFEFF/, '');
        texts.set(header[0]!, text);
      }
      at += size + 1;
    }
    return texts;
  }

  async fileCommittedAt(commit: string, path: string, signal: AbortSignal): Promise<string> {
    this.#assertCommit(commit);
    const logged = await this.#ok(['log', '-1', '--format=%ct', commit, '--', path], signal);
    const text = logged.stdout.toString('utf8').trim();
    if (text) return iso(text);
    return iso(
      (await this.#ok(['show', '-s', '--format=%ct', commit], signal)).stdout.toString('utf8'),
    );
  }

  async fileVersions(
    commit: string,
    path: string,
    since: string | null,
    limit: number,
    signal: AbortSignal,
  ): Promise<string[]> {
    this.#assertCommit(commit);
    if (since !== null && Number.isNaN(Date.parse(since)))
      throw new SyncError('permanent', 'Timestamp is invalid.');
    // One more than asked for: the oldest entry is the version before the window.
    const logged = await this.#ok(
      ['log', `-n${Math.max(1, Math.min(limit, 200)) + 1}`, '--format=%H %ct', commit, '--', path],
      signal,
    );
    const floor = since === null ? -Infinity : Date.parse(since) / 1000;
    const hashes: string[] = [];
    let beforeWindow = false;
    for (const line of logged.stdout.toString('utf8').split('\n')) {
      const [hash, time] = line.trim().split(' ');
      if (!hash || !/^[0-9a-f]{40,64}$/.test(hash)) continue;
      if (beforeWindow) break;
      hashes.push(hash);
      if (Number(time) < floor) beforeWindow = true;
    }
    const blobs: string[] = [];
    for (const hash of hashes) {
      const files = await this.listFiles(hash, path, signal);
      const file = files.find((f) => f.path === path);
      if (file && !blobs.includes(file.blob)) blobs.push(file.blob);
    }
    return blobs;
  }

  async isAncestor(ancestor: string, descendant: string, signal: AbortSignal): Promise<boolean> {
    this.#assertCommit(ancestor);
    this.#assertCommit(descendant);
    const result = await this.#git(['merge-base', '--is-ancestor', ancestor, descendant], signal);
    if (result.code > 1) throw new SyncError('permanent', 'A git command failed.');
    return result.code === 0;
  }

  commitFile(input: CommitInput, signal: AbortSignal): Promise<string> {
    this.#assertCommit(input.parent);
    return this.#locked(async () => {
      const blob = (
        await this.#ok(['hash-object', '-w', '--stdin'], signal, { input: input.text })
      ).stdout
        .toString('utf8')
        .trim();
      const extraBlobs: string[] = [];
      for (const file of input.extra ?? []) {
        extraBlobs.push(
          (await this.#ok(['hash-object', '-w', '--stdin'], signal, { input: file.text })).stdout
            .toString('utf8')
            .trim(),
        );
      }
      const indexFile = join(this.#dir, `index.${randomBytes(6).toString('hex')}`);
      try {
        const withIndex = { extraEnv: { GIT_INDEX_FILE: indexFile } };
        await this.#ok(['read-tree', input.parent], signal, withIndex);
        await this.#ok(
          ['update-index', '--add', '--cacheinfo', `${input.mode},${blob},${input.path}`],
          signal,
          withIndex,
        );
        for (const [i, file] of (input.extra ?? []).entries()) {
          await this.#ok(
            ['update-index', '--add', '--cacheinfo', `${file.mode},${extraBlobs[i]},${file.path}`],
            signal,
            withIndex,
          );
        }
        const tree = (await this.#ok(['write-tree'], signal, withIndex)).stdout
          .toString('utf8')
          .trim();
        const identity = {
          GIT_AUTHOR_NAME: input.author.name,
          GIT_AUTHOR_EMAIL: input.author.email,
          GIT_COMMITTER_NAME: input.author.name,
          GIT_COMMITTER_EMAIL: input.author.email,
        };
        const made = await this.#ok(
          ['commit-tree', tree, '-p', input.parent, '-m', input.message],
          signal,
          {
            extraEnv: identity,
          },
        );
        return made.stdout.toString('utf8').trim();
      } finally {
        await rm(indexFile, { force: true });
      }
    });
  }

  push(commit: string, branch: string, signal: AbortSignal): Promise<'ok' | 'rejected'> {
    this.#assertCommit(commit);
    return this.#locked(async () => {
      // No `+` in the refspec and no `--force`: the host refuses anything but a fast-forward.
      const sent = await this.#git(
        ['push', '--porcelain', '--', this.#url, `${commit}:refs/heads/${branch}`],
        signal,
        {
          network: true,
        },
      );
      if (sent.code === 0) return 'ok';
      const text = `${sent.stdout.toString('utf8')}\n${sent.stderr}`;
      if (/\[rejected\]|non-fast-forward|fetch first/i.test(text) && !/remote rejected/i.test(text))
        return 'rejected';
      if (/remote rejected|declined|protected branch/i.test(text))
        throw new SyncError('permanent', 'The repository refused the push.');
      throw networkFailure(text);
    });
  }

  #assertCommit(value: string): void {
    if (!/^[0-9a-f]{40,64}$/.test(value)) throw new SyncError('permanent', 'Invalid commit id.');
  }
}

export interface GitCliFactoryOptions {
  /** Data folder of the server (`config.dataDir`); mirrors live in `<dataDir>/sync/git-files`. */
  dataDir: string;
  /** Override for tests: the provider used for pull requests. */
  providerFor?: (config: Parameters<GitFilesRemoteFactory>[0], token: string) => GitProvider;
}

/** Production factory: provider and address from the configuration, token from the connection. */
export function createGitCliRemoteFactory(options: GitCliFactoryOptions): GitFilesRemoteFactory {
  return (config, credentials) => {
    const token = typeof credentials['token'] === 'string' ? credentials['token'] : '';
    let baseUrl: string | undefined;
    let provider: GitProvider;
    try {
      baseUrl = config.repository.baseUrl ? parseBaseUrl(config.repository.baseUrl) : undefined;
      provider =
        options.providerFor?.(config, token) ??
        createHostedProvider(config.repository.provider, { token, baseUrl });
    } catch {
      throw new SyncError(
        'invalid_config',
        'The server address of the repository is not acceptable.',
      );
    }
    const repo = { owner: config.repository.owner, name: config.repository.name };
    const url = provider.cloneUrl(repo);
    const key = createHash('sha256')
      .update(`${config.repository.provider}\n${url}`)
      .digest('hex')
      .slice(0, 24);
    return new GitCliRemote({
      url,
      token: token || null,
      mirrorDir: join(options.dataDir, 'sync', 'git-files', `${key}.git`),
      pullRequests: provider,
      repo,
    });
  };
}
