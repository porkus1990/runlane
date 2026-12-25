/**
 * Git worktrees of code runs (PLAN 6.5 step 1). Every repository has one bare mirror under
 * `<data>/repos`; runs work in `<data>/worktrees`. A configured `local_path` is only ever read to
 * find out its remote: its working directory is never touched.
 *
 * The mirror fetches into `refs/remotes/origin/*`, so fetching never overwrites run branches.
 * The agent can write into the mirror (config, hooks), so nothing that talks to the remote reads
 * it: fetching and pushing happen in a throwaway repository (`withCleanRepo`).
 * Its push URL is disabled so that an agent cannot push from a worktree; whoever pushes later
 * passes `Workspace.remoteUrl` explicitly.
 */
import { SystemError } from '@runlane/shared';
import { existsSync, rmdirSync, utimesSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHostedProvider, githubCloneUrl, isBelow } from '@runlane/providers';
import type { Card, Project, ProjectRepo } from '@runlane/shared';
import { agentEnv } from './env.ts';
import { finishStaged, removeStagedFiles } from './attachments.ts';
import { ConfigError } from './preflight.ts';
import { exec } from './process.ts';
import { acquireWorktreeLock, releaseWorktreeLock, worktreeLocked } from './worktree-lock.ts';
import { trimTrailingSlashes } from './trim-slashes.ts';

/** Time of the last `git gc` of a mirror. */
const GC_MARKER = 'runlane-gc';
const GC_INTERVAL_MS = 7 * 24 * 60 * 60_000;

/** For merges in a folder an agent wrote to: our identity, no hooks, no monitor program. */
const MERGE_CONFIG = [
  '-c',
  'user.name=Runlane',
  '-c',
  'user.email=runlane@localhost',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
];

const IDENTITY = [
  ['user.name', 'Runlane'],
  ['user.email', 'runlane@localhost'],
] as const;

export interface Workspace {
  workdir: string;
  branch: string;
  mirror: string;
  remoteUrl: string;
  defaultBranch: string;
  /** A newly created, empty repository: the run makes its first commit (PLAN 10.2). */
  initial?: boolean;
}

export interface PrepareInput {
  repo: ProjectRepo;
  project: Project;
  card: Card;
  attempt: number;
  runnerId: string;
  /** Commit to check out detached instead of the card's branch (review, P4-5). */
  at?: string | undefined;
  /** Run that takes the worktree; recorded in its lock file. */
  runId?: string | undefined;
  /** Token for private HTTPS remotes; only used for fetching, never stored. */
  token?: string | undefined;
  /** Address of the Gitea or GitLab server the token belongs to. */
  baseUrl?: string | undefined;
  signal?: AbortSignal;
}

export function kebab(text: string, max = 40): string {
  return text
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, max)
    .replace(/^-+|-+$/g, '');
}

export function branchName(project: Project, card: Card): string {
  const prefix = trimTrailingSlashes(project.defaults.branch_prefix ?? 'runlane');
  const title = kebab(card.title);
  return `${prefix}/${project.slug}-${card.number}${title ? `-${title}` : ''}`;
}

/** A single path component from server data; rejects traversal. */
function component(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9._-]/g, '-');
  if (safe === '' || safe === '.' || safe === '..') return '_';
  return safe;
}

/** Folder name of the worktree of one attempt, below `<data>/worktrees`. */
export function worktreeName(slug: string, cardNumber: number, attempt: number): string {
  return `${component(slug.toUpperCase())}-${cardNumber}-${attempt}`;
}

/** Path of the bare mirror of a repository below the data folder (see `Worktrees.mirrorPath`). */
export function mirrorPathIn(
  dataDir: string,
  repo: Pick<ProjectRepo, 'provider' | 'owner' | 'name'>,
): string {
  const owner = repo.owner.split('/').map(component);
  return join(resolve(dataDir), 'repos', repo.provider, ...owner, `${component(repo.name)}.git`);
}

export interface FinishedWorktree {
  workdir: string;
  mirror: string;
  mtimeMs: number;
}

export interface IdleMirror {
  mirror: string;
  mtimeMs: number;
}

export class Worktrees {
  /** Conflicting files of an open merge, per worktree. */
  #conflicts = new Map<string, string[]>();
  #dataDir: string;
  #localRoot: string | undefined;
  #locks = new Map<string, Promise<unknown>>();
  /** Worktrees of runs that are active right now. */
  #inUse = new Set<string>();

  constructor(dataDir: string, localRoot?: string) {
    this.#dataDir = resolve(dataDir);
    this.#localRoot = localRoot;
  }

  async #allowedLocal(path: string) {
    if (!this.#localRoot) return path;
    const root = await realpath(this.#localRoot);
    const target = await realpath(path);
    const offset = relative(root, target);
    if (
      root !== this.#localRoot ||
      !offset ||
      offset === '..' ||
      offset.startsWith('..' + sep) ||
      isAbsolute(offset)
    ) {
      throw new SystemError('log.local_outside');
    }
    return target;
  }

  mirrorPath(repo: ProjectRepo): string {
    return mirrorPathIn(this.#dataDir, repo);
  }

  async prepare(input: PrepareInput): Promise<Workspace> {
    // git reports resolved paths, so compare against the resolved data directory.
    await mkdir(this.#dataDir, { recursive: true });
    this.#dataDir = await realpath(this.#dataDir);
    const mirror = this.mirrorPath(input.repo);
    return this.#locked(mirror, () => this.#prepare(mirror, input));
  }

  /**
   * A fresh repository for the first commit of a new project (PLAN 10.2 step 3), or `null` if the
   * remote already has any ref: then the normal rules apply.
   */
  async prepareEmpty(input: PrepareInput): Promise<Workspace | null> {
    const { repo, project, card, attempt, signal } = input;
    await mkdir(join(this.#dataDir, 'worktrees'), { recursive: true });
    this.#dataDir = await realpath(this.#dataDir);
    const remoteUrl = await this.#remoteUrl(input);
    const auth = authEnv(remoteUrl, tokenFor(repo, remoteUrl, input.token, input.baseUrl));
    if (!(await isEmptyRemote(remoteUrl, auth, signal))) return null;
    const name = worktreeName(project.slug, card.number, attempt);
    const workdir = join(this.#dataDir, 'worktrees', name);
    this.#lock(workdir, input.runId);
    try {
      if (existsSync(workdir)) throw new SystemError('log.workdir_exists', { path: workdir });
      await this.#git(this.#dataDir, [
        'init',
        '--quiet',
        `--initial-branch=${repo.default_branch}`,
        workdir,
      ]);
    } catch (error) {
      this.#unlock(workdir);
      throw error;
    }
    await this.#identify(workdir);
    const branch = repo.default_branch;
    this.#inUse.add(workdir);
    return {
      workdir,
      branch,
      mirror: join(workdir, '.git'),
      remoteUrl,
      defaultBranch: branch,
      initial: true,
    };
  }

  /** What the commit of a review workspace changed against the default branch. */
  async diffOfReview(workspace: Workspace) {
    const { mirror, workdir, defaultBranch } = workspace;
    const head = await this.#git(workdir, ['rev-parse', 'HEAD']);
    const base = await this.#git(mirror, [
      'merge-base',
      `refs/remotes/origin/${defaultBranch}`,
      head,
    ]);
    // Never run a diff or text conversion program from a configuration an agent could write.
    const diff = ['diff', '--no-ext-diff', '--no-textconv'];
    return {
      base,
      head,
      stat: await this.#git(mirror, [...diff, '--stat', base, head]),
      diff: await this.#git(mirror, [...diff, base, head]),
    };
  }

  /**
   * Merges the fetched default branch into the card's branch (P4-7): never a rebase, never a force.
   * Conflicts stay in the worktree for the agent. `null`: the branch already contains everything.
   */
  async mergeDefault(workspace: Workspace): Promise<{ conflicts: string[] } | null> {
    const { mirror, workdir, defaultBranch } = workspace;
    const target = `refs/remotes/origin/${defaultBranch}`;
    return this.#locked(mirror, async () => {
      if (await this.#isAncestor(workdir, target, 'HEAD')) return null;
      const merge = await exec(
        'git',
        [...MERGE_CONFIG, 'merge', '--quiet', '--no-ff', '--no-edit', '--no-verify', target],
        { cwd: workdir, env: withConfig(agentEnv(process.env)), timeoutMs: 15 * 60_000 },
      );
      if (merge.code === 0) return { conflicts: [] };
      const unmerged = await this.#git(workdir, ['diff', '--name-only', '--diff-filter=U']);
      const conflicts = unmerged.split('\n').filter(Boolean);
      if (!conflicts.length) {
        throw new SystemError('log.git_failed', {
          command: 'merge',
          output: merge.stderr.trim().slice(-2000),
        });
      }
      this.#conflicts.set(workdir, conflicts);
      return { conflicts };
    });
  }

  /**
   * Ends an open merge. Resolved: committed. Not resolved: the state (with the agent's edits) is
   * kept on a `runlane-rescue/…` branch and the merge is aborted, so nothing is lost and no
   * conflict markers reach the card's branch.
   */
  async concludeMerge(workdir: string): Promise<'none' | 'merged' | 'unresolved'> {
    if (!(await this.#exists(workdir, 'MERGE_HEAD'))) return 'none';
    const env = agentEnv(process.env);
    const git = (args: string[]) => this.#git(workdir, [...MERGE_CONFIG, ...args], { env });
    const open = await git(['diff', '--name-only', '--diff-filter=U']);
    const unmerged = open.split('\n').filter(Boolean);
    const files = [...new Set([...(this.#conflicts.get(workdir) ?? []), ...unmerged])];
    const check = await exec('git', ['diff', '--check', 'HEAD', '--', ...files], {
      cwd: workdir,
      env: withConfig(env),
    });
    let unresolved = check.stdout.includes('leftover conflict marker');
    // Without `git add` a file only counts if both sides had it and the agent changed ours
    // (a binary or delete conflict leaves one side untouched and without markers).
    for (const file of unmerged) {
      const stages = await git(['ls-files', '--unmerged', '--', file]);
      const both = / 2\t/.test(stages) && / 3\t/.test(stages);
      const same = await exec('git', ['diff', '--quiet', 'HEAD', '--', file], {
        cwd: workdir,
        env: withConfig(env),
      });
      if (!both || same.code === 0) unresolved = true;
    }
    await git(['add', '--all']);
    this.#conflicts.delete(workdir);
    if (!unresolved) {
      await git(['commit', '--quiet', '--no-verify', '--no-edit']);
      return 'merged';
    }
    const tree = await git(['write-tree']);
    const rescue = await git([
      'commit-tree',
      tree,
      '-p',
      'HEAD',
      '-m',
      'Runlane: ungelöste Zusammenführung',
    ]);
    const name = `runlane-rescue/${basename(workdir)}-${Date.now()}`;
    await git(['update-ref', `refs/heads/${name}`, rescue]);
    await git(['merge', '--abort']);
    return 'unresolved';
  }

  /** Call when the run is over; the folder stays until `remove` or `removeStale`. */
  release(workdir: string): void {
    this.#inUse.delete(workdir);
    this.#unlock(workdir);
    // The age for `removeStale` counts from the end of the last run.
    try {
      const now = new Date();
      utimesSync(workdir, now, now);
    } catch {
      // Already gone.
    }
  }

  /**
   * Removes worktrees whose last run ended before `before` (PLAN 6.5 step 8). The branch stays in
   * the mirror, open changes are committed to it first; whatever cannot be saved that way stays.
   * The repository of a new project (`prepareEmpty`) is no worktree and is never removed: it may
   * hold the only copy of its commits.
   */
  async removeStale(
    before: number,
    onError: (workdir: string, error: Error) => void = () => {},
  ): Promise<string[]> {
    const removed: string[] = [];
    for (const item of await this.listFinished(onError)) {
      if (item.mtimeMs >= before) continue;
      try {
        if (await this.removeFinished(item, before)) removed.push(item.workdir);
      } catch (error) {
        onError(item.workdir, error as Error);
      }
    }
    return removed;
  }

  /** Removes the unused worktrees of cards that are done; open changes are committed first. */
  async removeRetired(cards: readonly { slug: string; number: number }[]): Promise<string[]> {
    const names = new Set(cards.map((c) => `${component(c.slug.toUpperCase())}-${c.number}`));
    const removed: string[] = [];
    for (const item of await this.listFinished()) {
      if (!names.has(basename(item.workdir).replace(/-\d+$/, ''))) continue;
      if (await this.removeFinished(item).catch(() => false)) removed.push(item.workdir);
    }
    return removed;
  }

  /**
   * Worktrees of this runner that no run uses right now and whose branch keeps their commits
   * (HL-9). The list comes from mirrors the agent can write to: only real folders of our own.
   */
  async listFinished(
    onError: (path: string, error: Error) => void = () => {},
  ): Promise<FinishedWorktree[]> {
    const data = await realpath(this.#dataDir).catch(() => null);
    if (!data) return [];
    this.#dataDir = data;
    const found: FinishedWorktree[] = [];
    for (const mirror of await mirrorsBelow(join(data, 'repos'))) {
      await this.#locked(mirror, async () => {
        await this.#git(mirror, ['worktree', 'prune']);
        const list = await this.#git(mirror, ['worktree', 'list', '--porcelain']);
        for (const block of list.split('\n\n')) {
          const lines = block.split('\n');
          const workdir = lines[0]!.slice('worktree '.length);
          if (dirname(workdir) !== join(data, 'worktrees')) continue;
          try {
            if ((await realpath(workdir)) !== workdir) continue;
            // A detached HEAD has no branch that would keep its commits.
            if (!lines.some((line) => line.startsWith('branch '))) continue;
            if (this.#inUse.has(workdir) || worktreeLocked(data, basename(workdir))) continue;
            found.push({ workdir, mirror, mtimeMs: (await stat(workdir)).mtimeMs });
          } catch (error) {
            onError(workdir, error as Error);
          }
        }
      }).catch((error: Error) => onError(mirror, error));
    }
    return found;
  }

  /**
   * Removes one worktree of `listFinished`; open changes are committed to its branch first. Asks
   * again whether it is still unused (and, with `notNewerThan`, still as old). Returns whether it
   * was removed.
   */
  async removeFinished(item: FinishedWorktree, notNewerThan = Infinity): Promise<boolean> {
    return this.#locked(item.mirror, async () => {
      const { workdir } = item;
      if (this.#inUse.has(workdir) || worktreeLocked(this.#dataDir, basename(workdir))) {
        return false;
      }
      if ((await stat(workdir)).mtimeMs >= notNewerThan) return false;
      await this.#keepChanges(workdir, 'vor dem Aufräumen');
      await this.#git(item.mirror, ['worktree', 'remove', '--force', workdir]);
      return true;
    });
  }

  /**
   * Mirrors without any worktree whose branches are all contained in a remote branch, so that
   * nothing is lost by removing them (HL-9). `mtimeMs` is the time of the last use.
   */
  async listIdleMirrors(): Promise<IdleMirror[]> {
    const data = await realpath(this.#dataDir).catch(() => null);
    if (!data) return [];
    this.#dataDir = data;
    const found: IdleMirror[] = [];
    for (const mirror of await mirrorsBelow(join(data, 'repos'))) {
      await this.#locked(mirror, async () => {
        if (await this.#mirrorIdle(mirror)) {
          found.push({ mirror, mtimeMs: (await stat(mirror)).mtimeMs });
        }
      }).catch(() => {});
    }
    return found;
  }

  async #mirrorIdle(mirror: string): Promise<boolean> {
    await this.#git(mirror, ['worktree', 'prune']);
    const list = await this.#git(mirror, ['worktree', 'list', '--porcelain']);
    // The first entry is the bare repository itself.
    if (list.split('\n\n').filter((block) => block.trim()).length > 1) return false;
    const heads = await this.#git(mirror, ['for-each-ref', '--format=%(objectname)', 'refs/heads']);
    for (const sha of heads.split('\n').filter(Boolean)) {
      const contained = await this.#git(mirror, [
        'for-each-ref',
        '--format=%(refname)',
        '--contains',
        sha,
        'refs/remotes',
      ]);
      if (!contained) return false;
    }
    return true;
  }

  /** Removes an idle mirror (`listIdleMirrors`) unless it was used again meanwhile. */
  async removeMirror(item: IdleMirror, notNewerThan = Infinity): Promise<boolean> {
    const base = join(this.#dataDir, 'repos');
    if (!item.mirror.startsWith(base + sep)) return false;
    return this.#locked(item.mirror, async () => {
      if ((await stat(item.mirror)).mtimeMs >= notNewerThan) return false;
      if (!(await this.#mirrorIdle(item.mirror))) return false;
      await rm(item.mirror, { recursive: true, force: true });
      // Empty owner folders go with it, but never `repos` itself.
      for (
        let dir = dirname(item.mirror);
        dir !== base && dir.startsWith(base + sep);
        dir = dirname(dir)
      ) {
        try {
          rmdirSync(dir);
        } catch {
          break;
        }
      }
      return true;
    });
  }

  /**
   * `git pack-refs` for every mirror and, once a week, `git gc` (automatic gc is off, so that it
   * never runs in the middle of a run). Returns how many mirrors were maintained.
   */
  async maintain(onError: (path: string, error: Error) => void = () => {}): Promise<number> {
    const data = await realpath(this.#dataDir).catch(() => null);
    if (!data) return 0;
    this.#dataDir = data;
    let done = 0;
    for (const mirror of await mirrorsBelow(join(data, 'repos'))) {
      await this.#locked(mirror, async () => {
        await this.#git(mirror, ['pack-refs', '--all']);
        const marker = join(mirror, GC_MARKER);
        const last = await stat(marker).then(
          (s) => s.mtimeMs,
          () => 0,
        );
        if (Date.now() - last >= GC_INTERVAL_MS) {
          // The mirror's configuration is writable by an agent: no secrets in this environment.
          await this.#git(mirror, [...MERGE_CONFIG, 'gc', '--quiet'], {
            env: agentEnv(process.env),
          });
          await writeFile(marker, '');
        }
        done++;
      }).catch((error: Error) => onError(mirror, error));
    }
    return done;
  }

  /** Deletes a worktree (after merge or close); the branch stays in the mirror. */
  async remove(mirror: string, workdir: string): Promise<void> {
    this.#assertOwn(workdir);
    await this.#locked(mirror, async () => {
      await this.#git(mirror, ['worktree', 'remove', '--force', workdir]).catch(async () => {
        await rm(workdir, { recursive: true, force: true });
        await this.#git(mirror, ['worktree', 'prune']);
      });
    });
  }

  async #prepare(mirror: string, input: PrepareInput): Promise<Workspace> {
    const { repo, project, card, attempt, signal } = input;
    const remoteUrl = await this.#remoteUrl(input);
    const auth = authEnv(remoteUrl, tokenFor(repo, remoteUrl, input.token, input.baseUrl));

    if (!existsSync(join(mirror, 'HEAD'))) {
      await mkdir(mirror, { recursive: true });
      await this.#git(mirror, ['init', '--bare', '--quiet']);
      await this.#git(mirror, ['remote', 'add', 'origin', remoteUrl]);
    }
    await this.#git(mirror, ['remote', 'set-url', 'origin', remoteUrl]);
    await this.#git(mirror, ['config', 'remote.origin.pushurl', 'disabled://runlane']);
    await this.#identify(mirror);
    await fetchIntoMirror(mirror, remoteUrl, auth, signal);
    // The age of an unused mirror counts from here (HL-9).
    const now = new Date();
    utimesSync(mirror, now, now);
    await this.#git(mirror, ['worktree', 'prune']);

    const base = `refs/remotes/origin/${repo.default_branch}`;
    if (!(await this.#exists(mirror, base))) {
      throw new SystemError('log.default_branch_missing', { branch: repo.default_branch });
    }
    // A review looks at one commit and never at a branch.
    const branch = input.at ? '' : (card.branch ?? branchName(project, card));
    if (branch === repo.default_branch) {
      throw new SystemError('log.never_on_default');
    }
    if (branch) await this.#git(mirror, ['check-ref-format', '--branch', branch]);

    const workdir = join(
      this.#dataDir,
      'worktrees',
      worktreeName(project.slug, card.number, attempt),
    );
    await mkdir(join(this.#dataDir, 'worktrees'), { recursive: true });
    // Fails cleanly if another run (maybe of another runner process) holds this worktree.
    this.#lock(workdir, input.runId);
    try {
      return await this.#checkout(mirror, input, workdir, branch, base, remoteUrl);
    } catch (error) {
      this.#unlock(workdir);
      throw error;
    }
  }

  async #checkout(
    mirror: string,
    input: PrepareInput,
    workdir: string,
    branch: string,
    base: string,
    remoteUrl: string,
  ): Promise<Workspace> {
    const { repo, attempt, at } = input;

    if (at) {
      if (!(await this.#exists(mirror, `${at}^{commit}`))) {
        throw new SystemError('log.commit_missing', { commit: at.slice(0, 12) });
      }
      if (existsSync(workdir)) throw new SystemError('log.workdir_exists', { path: workdir });
      await this.#git(mirror, ['worktree', 'add', '--quiet', '--detach', workdir, at]);
      this.#inUse.add(workdir);
      return { workdir, branch, mirror, remoteUrl, defaultBranch: repo.default_branch };
    }

    // A branch can only be checked out once: retire the worktree of an earlier attempt.
    const holder = await this.#worktreeOf(mirror, branch);
    if (holder) {
      // The lock of `workdir` itself was taken by this very call.
      const locked = holder !== workdir && worktreeLocked(this.#dataDir, basename(holder));
      if (this.#inUse.has(holder) || locked) {
        throw new SystemError('log.branch_busy', { branch });
      }
      this.#assertOwn(holder);
      await this.#keepChanges(holder, `vor Versuch ${attempt}`);
      await this.#git(mirror, ['worktree', 'remove', '--force', holder]);
    }
    if (existsSync(workdir)) throw new SystemError('log.workdir_exists', { path: workdir });

    const local = `refs/heads/${branch}`;
    const remote = `refs/remotes/origin/${branch}`;
    const hasRemote = await this.#exists(mirror, remote);
    if (await this.#exists(mirror, local)) {
      // Take over commits pushed by others, but never drop local ones.
      if (hasRemote && (await this.#isAncestor(mirror, local, remote))) {
        await this.#git(mirror, ['update-ref', local, remote]);
      }
      await this.#git(mirror, ['worktree', 'add', '--quiet', workdir, branch]);
    } else {
      const start = hasRemote ? remote : base;
      const args = ['worktree', 'add', '--quiet', '--no-track', '-b', branch, workdir, start];
      await this.#git(mirror, args);
    }
    this.#inUse.add(workdir);
    return { workdir, branch, mirror, remoteUrl, defaultBranch: repo.default_branch };
  }

  /**
   * Lets the agent commit on a machine without a git identity. An identity of the machine always
   * wins, also one that is set up later.
   */
  async #identify(repository: string): Promise<void> {
    const env = agentEnv(process.env);
    for (const [key, value] of IDENTITY) {
      const own = await Promise.all(
        ['--global', '--system'].map((scope) =>
          exec('git', ['config', scope, '--includes', '--get', key], { cwd: repository, env }),
        ),
      );
      const found = own.some((result) => result.code === 0 && result.stdout.trim());
      // `--unset-all` fails if there is nothing to remove, which is fine.
      await exec('git', ['config', '--local', ...(found ? ['--unset-all', key] : [key, value])], {
        cwd: repository,
        env,
      });
    }
  }

  #lock(workdir: string, runId: string | undefined): void {
    acquireWorktreeLock(this.#dataDir, basename(workdir), runId ?? null);
  }

  #unlock(workdir: string): void {
    releaseWorktreeLock(this.#dataDir, basename(workdir));
  }

  async #remoteUrl({ repo, runnerId, baseUrl }: PrepareInput): Promise<string> {
    const localPath = repo.runner_paths[runnerId] ?? repo.local_path;
    let url: string;
    if (localPath) {
      if (!existsSync(localPath)) {
        // Named on its own: repeating the run would not bring the folder back.
        throw new ConfigError('repo_path_missing', {
          code: 'log.local_path_missing',
          params: { path: localPath },
        });
      }
      const directory = await this.#allowedLocal(localPath);
      if (this.#localRoot && existsSync(join(directory, '.git'))) {
        const git = join(directory, '.git');
        if (!(await stat(git)).isDirectory() || (await realpath(git)) !== git) {
          throw new SystemError('log.linked_git_dirs');
        }
      }
      const found = await exec('git', ['-C', directory, 'remote', 'get-url', 'origin'], {
        env: gitEnv(),
      });
      url = found.code === 0 ? found.stdout.trim() : await realpath(directory);
      // A relative remote is relative to the folder it was configured in.
      if (url.startsWith('./') || url.startsWith('../')) url = resolve(directory, url);
      if (this.#localRoot && /^file:/i.test(url))
        url = await this.#allowedLocal(fileURLToPath(url));
      if (this.#localRoot && !/^[^/]+:/.test(url))
        url = await this.#allowedLocal(resolve(directory, url));
    } else if (repo.provider === 'github') {
      url = githubCloneUrl({ owner: component(repo.owner), name: component(repo.name) });
    } else if ((repo.provider === 'gitea' || repo.provider === 'gitlab') && baseUrl) {
      url = createHostedProvider(repo.provider, { token: '', baseUrl }).cloneUrl(repo);
    } else {
      throw new SystemError('log.repository_access', { provider: repo.provider });
    }
    if (url.startsWith('-')) throw new SystemError('log.repository_url');
    return url;
  }

  async #worktreeOf(mirror: string, branch: string): Promise<string | null> {
    const list = await this.#git(mirror, ['worktree', 'list', '--porcelain']);
    for (const block of list.split('\n\n')) {
      const lines = block.split('\n');
      if (!lines.includes(`branch refs/heads/${branch}`)) continue;
      return lines[0]!.slice('worktree '.length);
    }
    return null;
  }

  /** Commits leftovers of an earlier run so that removing its folder loses nothing. */
  async #keepChanges(workdir: string, when: string): Promise<void> {
    // Files of a run that was cut off go first, before anything is committed.
    await removeStagedFiles(this.#dataDir, workdir);
    await this.concludeMerge(workdir);
    await finishStaged(this.#dataDir, workdir);
    if ((await this.#git(workdir, ['status', '--porcelain'])) === '') return;
    // Filters and the like from a config the agent wrote must not see the runner's secrets.
    const env = agentEnv(process.env);
    await this.#git(workdir, ['add', '--all'], { env });
    await this.#git(
      workdir,
      [
        '-c',
        'user.name=Runlane',
        '-c',
        'user.email=runlane@localhost',
        'commit',
        '--quiet',
        '--no-verify',
        '-m',
        `Runlane: offene Änderungen ${when}`,
      ],
      { env },
    );
  }

  /** Refuses to commit in or delete any folder the runner did not create. */
  #assertOwn(path: string): void {
    const root = join(this.#dataDir, 'worktrees') + sep;
    if (resolve(path).startsWith(root)) return;
    throw new SystemError('log.foreign_folder', { path });
  }

  async #exists(mirror: string, ref: string): Promise<boolean> {
    const found = await exec('git', ['rev-parse', '--verify', '--quiet', ref], {
      cwd: mirror,
      env: gitEnv(),
    });
    return found.code === 0;
  }

  async #isAncestor(mirror: string, a: string, b: string): Promise<boolean> {
    const found = await exec('git', ['merge-base', '--is-ancestor', a, b], {
      cwd: mirror,
      env: gitEnv(),
    });
    return found.code === 0;
  }

  async #git(
    cwd: string,
    args: string[],
    options: { env?: Record<string, string>; signal?: AbortSignal | undefined } = {},
  ): Promise<string> {
    const result = await exec('git', args, {
      cwd,
      env: options.env ? withConfig(options.env) : gitEnv(),
      timeoutMs: 15 * 60_000,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (result.code !== 0) {
      throw new SystemError('log.git_failed', {
        command: args[0]!,
        output: result.stderr.trim().slice(-2000),
      });
    }
    return result.stdout.trim();
  }

  async #locked<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.#locks.set(
      key,
      next.catch(() => {}),
    );
    return next;
  }
}

/** The bare mirrors (`*.git` folders) below `repos/`, at any depth of the owner path. */
async function mirrorsBelow(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    if (entry.name.endsWith('.git') && existsSync(join(path, 'HEAD'))) found.push(path);
    else found.push(...(await mirrorsBelow(path)));
  }
  return found;
}

export async function isEmptyRemote(
  url: string,
  auth: Record<string, string>,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  return withCleanRepo(async (clean) => {
    const found = await exec('git', ['ls-remote', '--', url], {
      cwd: clean,
      env: gitEnv(auth),
      timeoutMs: 5 * 60_000,
      ...(signal ? { signal } : {}),
    });
    if (found.code !== 0) {
      throw new SystemError('log.git_failed', {
        command: 'ls-remote',
        output: found.stderr.trim().slice(-2000),
      });
    }
    return found.stdout.trim() === '';
  });
}

/** A token never leaves for another server, whatever the remote of a local clone says. */
export function tokenFor(
  repo: ProjectRepo,
  url: string,
  token: string | undefined,
  baseUrl?: string,
): string | undefined {
  if (repo.provider === 'local' || !URL.canParse(url)) return token;
  const base = repo.provider === 'github' ? 'https://github.com' : baseUrl;
  // `isBelow` also refuses plain http, except to this machine if the server is configured so.
  return base && isBelow(base, url) ? token : undefined;
}

/**
 * Settings for every git call of the runner, given through the environment so that they win over
 * any repository config: no hooks, no file system monitor, no background clean-up (which would
 * not know the refs of the mirror when it runs in a clean repository).
 */
const RUNNER_CONFIG: [string, string][] = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['gc.auto', '0'],
  ['maintenance.auto', 'false'],
];

/** Appends `RUNNER_CONFIG` to the `GIT_CONFIG_*` entries of an environment. */
function withConfig<T extends Record<string, string | undefined>>(env: T): T {
  const result: Record<string, string | undefined> = { ...env };
  let count = Number(env.GIT_CONFIG_COUNT ?? 0);
  for (const [key, value] of RUNNER_CONFIG) {
    result[`GIT_CONFIG_KEY_${count}`] = key;
    result[`GIT_CONFIG_VALUE_${count}`] = value;
    count++;
  }
  result.GIT_CONFIG_COUNT = String(count);
  return result as T;
}

/**
 * The runner's environment without variables that would redirect git to another repository and
 * without Runlane secrets.
 */
export function gitEnv(extra: Record<string, string> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(WERKBANK_|RUNLANE_|GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|COMMON_DIR|NAMESPACE|CONFIG_))/.test(
        key,
      )
    ) {
      delete env[key];
    }
  }
  return withConfig({
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    // No `ext::` or other remote helpers from repository data.
    GIT_ALLOW_PROTOCOL: 'file:git:http:https:ssh',
    ...extra,
  });
}

/**
 * Passes the token through the environment (`GIT_CONFIG_COUNT`, see `git help config`), so it
 * appears neither in the process list nor in any config file, and only for this host. Neither the
 * user's global config (which the agent could have changed) nor credential helpers apply then.
 */
export function authEnv(url: string, token: string | undefined): Record<string, string> {
  if (!token || !/^https?:\/\//.test(url)) return {};
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: `http.${new URL(url).origin}/.extraheader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
    GIT_CONFIG_KEY_1: 'credential.helper',
    GIT_CONFIG_VALUE_1: '',
    // A redirect would take the header to wherever it points.
    GIT_CONFIG_KEY_2: 'http.followRedirects',
    GIT_CONFIG_VALUE_2: 'false',
  };
}

/**
 * Runs `task` in a new bare repository with a pristine config. Network operations happen there, so
 * that no `url.insteadOf`, proxy, TLS setting or hook in the mirror can redirect or observe them.
 */
export async function withCleanRepo<T>(task: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'rl-git-'));
  try {
    const made = await exec('git', ['init', '--bare', '--quiet'], { cwd: dir, env: gitEnv() });
    if (made.code !== 0)
      throw new SystemError('log.git_failed', { command: 'init', output: made.stderr.trim() });
    return await task(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * `git fetch --prune` of the remote's branches into `refs/remotes/origin/*` of the mirror: the
 * objects are written straight into the mirror, the refs are copied there and back by hand.
 */
async function fetchIntoMirror(
  mirror: string,
  url: string,
  auth: Record<string, string>,
  signal: AbortSignal | undefined,
): Promise<void> {
  await withCleanRepo(async (clean) => {
    const env = gitEnv({ ...auth });
    const run = async (cwd: string, args: string[], extra: Record<string, string> = {}) => {
      const result = await exec('git', args, {
        cwd,
        env: { ...env, ...extra },
        timeoutMs: 15 * 60_000,
        ...(signal ? { signal } : {}),
      });
      if (result.code !== 0) {
        throw new SystemError('log.git_failed', {
          command: args[0]!,
          output: result.stderr.trim().slice(-2000),
        });
      }
    };
    const objects = { GIT_OBJECT_DIRECTORY: join(mirror, 'objects') };
    const before = await listRefs(mirror);
    const packed = [...before].map(([ref, sha]) => `${sha} ${ref}\n`).join('');
    await writeFile(join(clean, 'packed-refs'), packed);
    await run(
      clean,
      [
        'fetch',
        '--prune',
        '--quiet',
        '--no-tags',
        '--',
        url,
        '+refs/heads/*:refs/remotes/origin/*',
      ],
      objects,
    );
    const after = await listRefs(clean, objects);
    for (const [ref, sha] of after) {
      if (before.get(ref) !== sha) await run(mirror, ['update-ref', ref, sha]);
    }
    for (const ref of before.keys()) {
      if (!after.has(ref)) await run(mirror, ['update-ref', '-d', ref]);
    }
  });
}

/** Remote-tracking refs with their commits, read from the files (command output is capped). */
async function listRefs(
  repo: string,
  extra: Record<string, string> = {},
): Promise<Map<string, string>> {
  const env = gitEnv(extra);
  const packed = await exec('git', ['pack-refs', '--all', '--no-prune'], { cwd: repo, env });
  if (packed.code !== 0)
    throw new SystemError('log.git_failed', { command: 'pack-refs', output: packed.stderr.trim() });
  const refs = new Map<string, string>();
  const file = await readFile(join(repo, 'packed-refs'), 'utf8').catch(() => '');
  for (const line of file.split('\n')) {
    const [sha, ref] = line.split(' ');
    if (sha && ref?.startsWith('refs/remotes/origin/')) refs.set(ref, sha);
  }
  return refs;
}
