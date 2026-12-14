/** Test helpers: a local bare repository as "remote" plus example assignments. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cardFixture,
  projectFixture,
  projectRepoFixture,
} from '@werkbank/shared/fixtures/entities';
import type { Card, Project, ProjectRepo } from '@werkbank/shared';

export function git(cwd: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.org'];
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  return execFileSync('git', [...identity, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();
}

export function commitFile(cwd: string, name: string, content: string): void {
  writeFileSync(join(cwd, name), content);
  git(cwd, 'add', name);
  git(cwd, 'commit', '--quiet', '-m', name);
}

export interface Sandbox {
  root: string;
  /** Bare repository that stands in for GitHub. */
  remote: string;
  /** A clone to push further commits from. */
  seed: string;
  remove(): void;
}

export function createSandbox(): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-runner-')));
  const remote = join(root, 'remote.git');
  const seed = join(root, 'seed');
  git(root, 'init', '--quiet', '--bare', '--initial-branch=main', remote);
  git(root, 'clone', '--quiet', remote, seed);
  git(seed, 'checkout', '--quiet', '-b', 'main');
  commitFile(seed, 'README.md', 'Demo\n');
  git(seed, 'push', '--quiet', 'origin', 'main');
  return { root, remote, seed, remove: () => rmSync(root, { recursive: true, force: true }) };
}

export function testRepo(localPath: string): ProjectRepo {
  return { ...projectRepoFixture, provider: 'local', local_path: localPath };
}

export const testProject: Project = { ...projectFixture, defaults: {} };
export const testCard: Card = { ...cardFixture, title: 'Über den Fehler: Größe prüfen' };
