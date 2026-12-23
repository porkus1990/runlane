/**
 * Removes the files a project left on a runner's data folder (HD-2b): the worktrees of its runs,
 * the run folders and, unless another project still uses the repository, the bare mirror.
 * Only paths below the data folder are touched; anything else named in the input is skipped.
 */
import { lstat, readdir, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { ProjectRepo } from '@runlane/shared';
import { mirrorPathIn, worktreeName } from './worktrees.ts';

type RepoRef = Pick<ProjectRepo, 'provider' | 'owner' | 'name'>;

export interface PurgeInput {
  slug: string;
  /** Repositories of the project whose mirror may go. */
  repos: RepoRef[];
  /** Repositories of other projects: their mirrors stay. */
  keepRepos: RepoRef[];
  runs: { id: string; workdir: string | null; attempt: number; card_number: number }[];
}

export interface PurgeResult {
  worktrees: number;
  mirrors: number;
  run_folders: number;
}

const below = (root: string, path: string) => {
  const full = resolve(path);
  return full !== root && full.startsWith(root + sep);
};

async function present(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

export async function purgeProjectFiles(dataDir: string, input: PurgeInput): Promise<PurgeResult> {
  const data = resolve(dataDir);
  const result: PurgeResult = { worktrees: 0, mirrors: 0, run_folders: 0 };
  const trees = join(data, 'worktrees');
  const names = new Set<string>();
  for (const run of input.runs) {
    names.add(worktreeName(input.slug, run.card_number, run.attempt));
    if (run.workdir && below(trees, run.workdir)) {
      names.add(resolve(run.workdir).slice(trees.length + 1));
    }
  }
  for (const name of names) {
    // Only direct children of `worktrees/`; recorded paths could be deeper or forged.
    if (name.includes(sep)) continue;
    const path = join(trees, name);
    if (!(await present(path))) continue;
    await rm(path, { recursive: true, force: true });
    await rm(join(data, 'locks', `${name}.lock`), { force: true });
    result.worktrees += 1;
  }
  const keep = new Set(input.keepRepos.map((r) => mirrorPathIn(data, r)));
  for (const repo of input.repos) {
    const mirror = mirrorPathIn(data, repo);
    if (keep.has(mirror) || !below(join(data, 'repos'), mirror) || !(await present(mirror))) {
      continue;
    }
    await rm(mirror, { recursive: true, force: true });
    result.mirrors += 1;
  }
  const runsDir = join(data, 'runs');
  const folders = new Set(await readdir(runsDir).catch(() => [] as string[]));
  for (const run of input.runs) {
    if (!folders.has(run.id)) continue;
    await rm(join(runsDir, run.id), { recursive: true, force: true });
    result.run_folders += 1;
  }
  return result;
}
