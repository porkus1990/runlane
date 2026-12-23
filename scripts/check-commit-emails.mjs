#!/usr/bin/env node
// The repository is public: every commit must use a GitHub noreply address.
// Usage: check-commit-emails.mjs [revision range]; as a pre-push hook it reads refs from stdin.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ZERO = /^0+$/;

export function isAllowed(email) {
  return email === 'noreply@github.com' || /^[^@\s]+@users\.noreply\.github\.com$/.test(email);
}

/** `git push` hands over `<local ref> <local sha> <remote ref> <remote sha>` per line. */
export function rangesOf(stdin) {
  return stdin
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length === 4 && !ZERO.test(parts[1]))
    .map(([, local, , remote]) =>
      ZERO.test(remote) ? [local, '--not', '--remotes'] : [local, `^${remote}`],
    );
}

export function violations(args, cwd = process.cwd()) {
  const out = execFileSync('git', ['log', '--format=%h%x09%ae%x09%ce', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t'))
    .filter(([, author, committer]) => !isAllowed(author) || !isAllowed(committer))
    .map(([hash]) => hash);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hook = process.argv[2] === '--pre-push';
  const ranges = hook ? rangesOf(readFileSync(0, 'utf8')) : [[process.argv[2] ?? 'HEAD']];
  const found = [...new Set(ranges.flatMap((range) => violations(range)))];
  if (found.length) {
    // Without the address itself: CI logs are public too.
    console.error(
      `Commits ohne GitHub-noreply-Adresse: ${found.join(', ')}\n` +
        'git config user.email "<ID>+<Name>@users.noreply.github.com" setzen und die Commits neu schreiben.',
    );
    process.exit(1);
  }
}
