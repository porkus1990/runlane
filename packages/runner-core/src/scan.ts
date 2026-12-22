/**
 * Finds git repositories below the projects root of a runner (PLAN 10.1, import of local
 * folders). Only the root configured on the runner is read; the server cannot choose it.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { exec } from './process.ts';
import type { FoundRepo } from './protocol.ts';
import { gitEnv } from './worktrees.ts';

const MAX_REPOS = 500;

/** `~` is the home directory of the runner; `null` if no root is configured. */
export function projectsRoot(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  return resolve(value.trim().replace(/^~(?=$|\/|\\)/, homedir()));
}

/** Remote addresses can carry a token; it must not leave the runner. */
export function withoutCredentials(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1');
}

async function git(dir: string, ...args: string[]): Promise<string | null> {
  const result = await exec('git', ['-C', dir, ...args], { env: gitEnv(), timeoutMs: 20_000 });
  return result.code === 0 ? result.stdout.trim() || null : null;
}

async function describe(path: string, name: string): Promise<FoundRepo> {
  const origin = await git(path, 'remote', 'get-url', 'origin');
  const originHead = await git(path, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
  const current = await git(path, 'symbolic-ref', '--short', 'HEAD');
  return {
    name,
    path,
    origin: origin && withoutCredentials(origin),
    default_branch: originHead?.replace(/^origin\//, '') ?? current ?? 'main',
    last_commit_at: await git(path, 'log', '-1', '--format=%cI'),
  };
}

async function folders(dir: string, managed: boolean): Promise<{ name: string; path: string }[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const found: { name: string; path: string }[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const path = join(dir, entry.name);
    // Linked folders count too (e.g. a link to a Windows drive under WSL).
    if (entry.isDirectory() || (!managed && entry.isSymbolicLink() && (await isDirectory(path)))) {
      found.push({ name: entry.name, path });
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

const isDirectory = (path: string) =>
  stat(path).then(
    (s) => s.isDirectory(),
    () => false,
  );

/** A managed runner scans standalone Git directories inside its project root. */
const isRepository = (path: string, managed: boolean) =>
  managed
    ? lstat(join(path, '.git')).then(
        (entry) => entry.isDirectory(),
        () => false,
      )
    : isDirectory(join(path, '.git'));

/** The folders directly in the root and one level below those that are no repository. */
export async function scanRepos(root: string, managed = false): Promise<FoundRepo[]> {
  if (!existsSync(root)) throw new Error(`Der Projektordner ${root} fehlt.`);
  if (managed && (await realpath(root)) !== root)
    throw new Error('Der Projektordner muss ein eigenes Verzeichnis sein.');
  const found: FoundRepo[] = [];
  const seen = new Set<string>();
  const add = async (entry: { name: string; path: string }) => {
    const real = await realpath(entry.path);
    if (seen.has(real) || found.length >= MAX_REPOS) return;
    seen.add(real);
    found.push(await describe(entry.path, entry.name));
  };
  for (const entry of await folders(root, managed)) {
    if (await isRepository(entry.path, managed)) await add(entry);
    else {
      for (const child of await folders(entry.path, managed)) {
        if (await isRepository(child.path, managed)) await add(child);
      }
    }
  }
  return found;
}

/** Short, stable stand-in for the owner of a folder without a host. */
export const pathKey = (path: string) =>
  createHash('sha256').update(path).digest('hex').slice(0, 8);

/** The last commits of a workspace, for read-only runs whose agent cannot run git. */
export async function recentCommits(workdir: string): Promise<string | null> {
  return git(workdir, 'log', '-n', '30', '--date=short', '--format=%h %ad %s');
}
