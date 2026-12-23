import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isAllowed, rangesOf, violations } from './check-commit-emails.mjs';

test('only GitHub noreply addresses pass', () => {
  assert.ok(isAllowed('1+dev@users.noreply.github.com'));
  assert.ok(isAllowed('noreply@github.com'));
  assert.ok(!isAllowed('dev@example.com'));
  assert.ok(!isAllowed('x@users.noreply.github.com.example.com'));
});

test('a private address is found by commit', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'runlane-mail-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    git('init', '-q');
    const commit = (email) => {
      git(
        '-c',
        'user.name=Dev',
        '-c',
        `user.email=${email}`,
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'x',
      );
      return git('rev-parse', '--short', 'HEAD');
    };
    commit('1+dev@users.noreply.github.com');
    const bad = commit('dev@example.com');
    assert.deepEqual(violations(['HEAD'], cwd), [bad]);
    assert.deepEqual(violations(['HEAD~1'], cwd), []);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('pre-push input: new branches, updates and deletions', () => {
  const zero = '0'.repeat(40);
  assert.deepEqual(
    rangesOf(
      `refs/heads/a aaa refs/heads/a ${zero}\nrefs/heads/b bbb refs/heads/b ccc\n(delete) ${zero} refs/heads/c ddd\n`,
    ),
    [
      ['aaa', '--not', '--remotes'],
      ['bbb', '^ccc'],
    ],
  );
});
