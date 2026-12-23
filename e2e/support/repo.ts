/** A small local git repository that runs of the specs can work on. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function createRepo(name: string): string {
  const path = resolve(process.env['E2E_OUTPUT'] ?? 'test-results', 'repos', name);
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.org', '-C', path, ...args],
      { stdio: 'ignore' },
    );
  git('init', '--initial-branch=main');
  writeFileSync(`${path}/README.md`, '# Test\n');
  git('add', '.');
  git('commit', '-m', 'start');
  return path;
}
