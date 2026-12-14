import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { projectsRoot, scanRepos, withoutCredentials } from './scan.ts';
import { createSandbox, git } from './testing/git.ts';

test('finds repositories up to two levels, follows links and hides tokens', async () => {
  const box = createSandbox();
  try {
    const root = join(box.root, 'projects');
    mkdirSync(join(root, 'group'), { recursive: true });
    git(root, 'clone', '--quiet', box.remote, join(root, 'group', 'inner'));
    git(
      join(root, 'group', 'inner'),
      'remote',
      'set-url',
      'origin',
      'https://user:secret@github.com/me/inner.git',
    );
    symlinkSync(box.seed, join(root, 'linked'));
    const found = await scanRepos(root);
    expect(found.map((r) => [r.name, r.origin])).toEqual([
      ['inner', 'https://github.com/me/inner.git'],
      ['linked', box.remote],
    ]);
    expect(found[1]).toMatchObject({ default_branch: 'main' });
  } finally {
    box.remove();
  }
});

test('configured root and credentials', () => {
  expect(projectsRoot('')).toBeNull();
  expect(projectsRoot('~/code')).not.toContain('~');
  expect(withoutCredentials('git@github.com:me/a.git')).toBe('git@github.com:me/a.git');
});
