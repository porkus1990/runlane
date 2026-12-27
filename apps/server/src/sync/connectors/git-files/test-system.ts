/**
 * Test double for the `git-files` connector: a real local Git repository (bare "remote" + working copy in a
 * temporary folder, no network) behind the real `GitCliRemote`. Implements the contract's `ContractSystem`.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeProvider, type FakeGitProvider } from '@runlane/providers';
import {
  SyncError,
  type ContractOp,
  type ContractSystem,
  type InjectedFailure,
} from '@runlane/sync-sdk';
import type { GitFilesConfig } from './config.ts';
import { GitCliRemote } from './git-cli.ts';
import type { GitFilesRemote, GitFilesRemoteFactory, RemotePurpose } from './remote.ts';

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Test Author',
  GIT_AUTHOR_EMAIL: 'author@example.invalid',
  GIT_COMMITTER_NAME: 'Test Author',
  GIT_COMMITTER_EMAIL: 'author@example.invalid',
};

export class GitFilesTestSystem implements ContractSystem {
  readonly root = mkdtempSync(join(tmpdir(), 'rl-gitfiles-'));
  readonly remoteDir = join(this.root, 'remote.git');
  readonly workDir = join(this.root, 'work');
  readonly hookLog = join(this.root, 'pushes.log');
  readonly provider: FakeGitProvider = createFakeProvider();
  /** Runs once between the local commit and the push of the connector (simulates a concurrent writer). */
  beforePush: (() => void) | null = null;
  private counter = 0;
  private failures = new Map<ContractOp, InjectedFailure[]>();
  private hangs = new Set<ContractOp>();
  private calls = new Map<ContractOp, number>();

  private readonly config: GitFilesConfig;

  constructor(config: GitFilesConfig) {
    this.config = config;
    this.git(['init', '--bare', '--quiet', '-b', 'main', this.remoteDir], this.root);
    this.git(['config', 'receive.denyNonFastForwards', 'true'], this.remoteDir);
    this.git(['config', 'receive.denyDeletes', 'true'], this.remoteDir);
    mkdirSync(join(this.remoteDir, 'hooks'), { recursive: true });
    const hook = join(this.remoteDir, 'hooks', 'pre-receive');
    writeFileSync(
      hook,
      `#!/bin/sh\nwhile read old new ref; do echo "$old $new $ref" >> "${this.hookLog}"; done\n`,
    );
    chmodSync(hook, 0o755);
    this.git(['clone', '--quiet', this.remoteDir, this.workDir], this.root);
    this.git(['checkout', '--quiet', '-b', 'main'], this.workDir);
    writeFileSync(join(this.workDir, 'README.md'), 'test\n');
    this.commit('init');
    this.provider.addRepo({ owner: 'example', name: 'boards' });
  }

  git(args: string[], cwd: string): string {
    return execFileSync('git', args, {
      cwd,
      env: {
        PATH: process.env['PATH'],
        HOME: this.root,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        ...IDENTITY,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  private commit(message: string): void {
    this.git(['add', '-A'], this.workDir);
    this.git(['commit', '--quiet', '-m', message], this.workDir);
    this.git(['push', '--quiet', 'origin', 'main'], this.workDir);
  }

  /** Brings the working copy up to date with the remote. */
  sync(): void {
    this.git(['fetch', '--quiet', 'origin'], this.workDir);
    this.git(['reset', '--quiet', '--hard', 'origin/main'], this.workDir);
  }

  filePath(boardId: string): string {
    return join(this.workDir, boardId);
  }

  /** Reads a board file of the working copy as an object. */
  readDoc(boardId: string): { cards: Record<string, unknown>[] } & Record<string, unknown> {
    this.sync();
    return JSON.parse(readFileSync(this.filePath(boardId), 'utf8'));
  }

  /** Foreign edit: changes the board file in the repository by another writer and pushes it. */
  foreignEdit(
    boardId: string,
    edit: (doc: { cards: Record<string, unknown>[] } & Record<string, unknown>) => void,
  ): void {
    this.sync();
    const doc = JSON.parse(readFileSync(this.filePath(boardId), 'utf8'));
    edit(doc);
    writeFileSync(this.filePath(boardId), `${JSON.stringify(doc, null, 2)}\n`);
    this.commit('foreign edit');
  }

  writeFile(path: string, text: string): void {
    this.sync();
    mkdirSync(join(this.workDir, path, '..'), { recursive: true });
    writeFileSync(this.filePath(path), text);
    this.commit(`write ${path}`);
  }

  /** Tip of a branch in the remote repository, or null. */
  remoteHead(branch = 'main'): string | null {
    try {
      return this.git(['rev-parse', '--verify', `refs/heads/${branch}`], this.remoteDir).trim();
    } catch {
      return null;
    }
  }

  /** Every ref update the remote received: `[old, new, ref]`. */
  pushLog(): [string, string, string][] {
    try {
      return readFileSync(this.hookLog, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => l.split(' ') as [string, string, string]);
    } catch {
      return [];
    }
  }

  isAncestor(a: string, b: string): boolean {
    try {
      this.git(['merge-base', '--is-ancestor', a, b], this.remoteDir);
      return true;
    } catch {
      return false;
    }
  }

  readonly remoteFactory: GitFilesRemoteFactory = (_config, credentials) =>
    this.wrap(
      new GitCliRemote({
        url: `file://${this.remoteDir}`,
        token: typeof credentials['token'] === 'string' ? credentials['token'] : null,
        mirrorDir: join(this.root, 'mirror.git'),
        pullRequests: this.provider,
        repo: { owner: 'example', name: 'boards' },
      }),
    );

  private async enter(purpose: RemotePurpose, signal: AbortSignal): Promise<void> {
    const op = purpose as ContractOp;
    this.calls.set(op, (this.calls.get(op) ?? 0) + 1);
    if (this.hangs.delete(op)) {
      await new Promise<never>((_, reject) => {
        const onAbort = () => reject(new SyncError('transient', 'Request aborted.'));
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    const failure = this.failures.get(op)?.shift();
    if (failure) {
      const upstream = failure.leak ? `upstream said: ${failure.leak}` : 'upstream failure';
      throw new SyncError(failure.kind, `Request failed (${failure.kind}): ${upstream}`, {
        retryAfterMs: failure.retryAfterMs ?? 0,
      });
    }
  }

  private wrap(inner: GitCliRemote): GitFilesRemote {
    return {
      pullRequests: inner.pullRequests,
      repo: inner.repo,
      fetchBranch: async (branch, purpose, signal) => {
        await this.enter(purpose, signal);
        return inner.fetchBranch(branch, purpose, signal);
      },
      remoteHead: async (branch, purpose, signal) => {
        await this.enter(purpose, signal);
        return inner.remoteHead(branch, purpose, signal);
      },
      remoteHeads: async (prefix, purpose, signal) => {
        await this.enter(purpose, signal);
        return inner.remoteHeads(prefix, purpose, signal);
      },
      lastTip: (b, s) => inner.lastTip(b, s),
      mergeBase: (a, b, s) => inner.mergeBase(a, b, s),
      listFiles: (c, p, s) => inner.listFiles(c, p, s),
      readBlobs: (b, m, s) => inner.readBlobs(b, m, s),
      fileCommittedAt: (c, p, s) => inner.fileCommittedAt(c, p, s),
      fileVersions: (c, p, since, limit, s) => inner.fileVersions(c, p, since, limit, s),
      isAncestor: (a, b, s) => inner.isAncestor(a, b, s),
      commitFile: (i, s) => inner.commitFile(i, s),
      push: async (commit, branch, signal) => {
        const hook = this.beforePush;
        this.beforePush = null;
        hook?.();
        return inner.push(commit, branch, signal);
      },
    };
  }

  // --- ContractSystem -------------------------------------------------------------------------------------------

  reset(): void {
    this.failures.clear();
    this.hangs.clear();
    this.calls.clear();
  }

  seedBoards(count: number): string[] {
    this.sync();
    const ids: string[] = [];
    mkdirSync(join(this.workDir, 'board', 'projects'), { recursive: true });
    for (let i = 0; i < count; i += 1) {
      this.counter += 1;
      const id = `board/projects/b${String(this.counter).padStart(4, '0')}.json`;
      const doc = {
        title: `Board ${this.counter}`,
        columns: [
          { id: 'open', title: 'Open' },
          { id: 'done', title: 'Done' },
        ],
        cards: [],
      };
      writeFileSync(join(this.workDir, id), `${JSON.stringify(doc, null, 2)}\n`);
      ids.push(id);
    }
    this.commit('seed boards');
    return ids;
  }

  seedItems(boardId: string, count: number): string[] {
    const ids: string[] = [];
    this.foreignEdit(boardId, (doc) => {
      for (let i = 0; i < count; i += 1) {
        this.counter += 1;
        const id = `c${String(this.counter).padStart(6, '0')}`;
        doc.cards.push({ id, column: 'open', title: `Item ${i}`, text: '' });
        ids.push(id);
      }
    });
    return ids;
  }

  updateItem(boardId: string, externalId: string, fields: Record<string, string>): void {
    this.foreignEdit(boardId, (doc) => {
      const card = doc.cards.find((c) => c['id'] === externalId);
      if (!card) throw new SyncError('not_found', 'Item not found.');
      for (const [key, value] of Object.entries(fields)) {
        const path = this.config.mapping.fields[key];
        if (path) card[path] = value;
      }
    });
  }

  deleteItem(boardId: string, externalId: string): void {
    this.foreignEdit(boardId, (doc) => {
      doc.cards = doc.cards.filter((c) => c['id'] !== externalId);
    });
  }

  itemCount(boardId: string): number {
    return this.readDoc(boardId).cards.length;
  }

  failNext(op: ContractOp, failure: InjectedFailure): void {
    this.failures.set(op, [...(this.failures.get(op) ?? []), failure]);
  }

  hangNext(op: ContractOp): void {
    this.hangs.add(op);
  }

  callCount(op: ContractOp): number {
    return this.calls.get(op) ?? 0;
  }

  dispose(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}
