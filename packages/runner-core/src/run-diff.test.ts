/** The changes of a run, read from real repositories; the agent's configuration runs nothing. */
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { DIFF_LIMITS, numberLines, runDiffSchema, type RunDiff } from '@runlane/shared/run-diff';
import { collectRunDiff, shareRunDiff } from './run-diff.ts';
import { commitFile, createSandbox, git, type Sandbox } from './testing/git.ts';

let box: Sandbox;
let repo: string;

beforeEach(() => {
  box = createSandbox();
  repo = box.seed;
  commitFile(repo, 'alt.txt', 'eins\nzwei\ndrei\n');
  commitFile(repo, 'weg.txt', 'weg\n');
  commitFile(repo, 'umzug.txt', 'a\nb\nc\nd\ne\nf\ng\nh\n');
  git(repo, 'checkout', '--quiet', '-b', 'runlane/demo-1');
});
afterEach(() => box.remove());

function commit(message = 'Änderungen') {
  git(repo, 'add', '--all');
  git(repo, 'commit', '--quiet', '-m', message);
}

const collect = (redact: (text: string) => string = (text) => text) =>
  collectRunDiff({
    mirror: join(repo, '.git'),
    base: 'refs/heads/main',
    head: 'refs/heads/runlane/demo-1',
    redact,
    signal: new AbortController().signal,
  });

const file = (diff: Omit<RunDiff, 'mergeable'>, path: string) =>
  diff.files.find((f) => f.path === path)!;

describe('changes of a run', () => {
  test('new, changed, deleted, renamed and binary files with exact names', async () => {
    writeFileSync(join(repo, 'Größe prüfen.txt'), 'neu\nzweite\r\n');
    writeFileSync(join(repo, 'alt.txt'), 'eins\nZWEI\ndrei\n');
    rmSync(join(repo, 'weg.txt'));
    git(repo, 'mv', 'umzug.txt', 'neuer ort.txt');
    writeFileSync(join(repo, 'bild.bin'), Buffer.from([0, 1, 2, 0, 255]));
    writeFileSync(join(repo, 'leer.txt'), '');
    commit();
    const diff = await collect();
    expect(runDiffSchema.parse({ ...diff, mergeable: true }).more).toBe(0);
    expect(file(diff, 'Größe prüfen.txt')).toMatchObject({
      status: 'added',
      additions: 2,
      hunks: [{ lines: ['+neu', '+zweite'] }],
    });
    const changed = file(diff, 'alt.txt');
    expect(changed).toMatchObject({ status: 'modified', additions: 1, deletions: 1 });
    expect(numberLines(changed.hunks[0]!)).toEqual([
      { kind: ' ', old: 1, new: 1, text: 'eins' },
      { kind: '-', old: 2, new: null, text: 'zwei' },
      { kind: '+', old: null, new: 2, text: 'ZWEI' },
      { kind: ' ', old: 3, new: 3, text: 'drei' },
    ]);
    expect(file(diff, 'weg.txt')).toMatchObject({ status: 'deleted', deletions: 1 });
    expect(file(diff, 'neuer ort.txt')).toMatchObject({
      status: 'renamed',
      old_path: 'umzug.txt',
      hunks: [],
    });
    expect(file(diff, 'bild.bin')).toMatchObject({ binary: true, hunks: [] });
    expect(file(diff, 'leer.txt')).toMatchObject({ status: 'added', hunks: [] });
  });

  test('names and lines cannot fake another file', async () => {
    writeFileSync(join(repo, 'x\ny.txt'), 'a\rdiff --git a/z b/z\n@@ -1 +1 @@\n');
    writeFileSync(join(repo, 'zz.txt'), 'danach\n');
    commit();
    const diff = await collect();
    expect(diff.files.map((f) => f.path)).toEqual(['x\ny.txt', 'zz.txt']);
    expect(diff.files[0]!.hunks[0]!.lines).toEqual(['+a\rdiff --git a/z b/z', '+@@ -1 +1 @@']);
    expect(diff.files[1]!.hunks[0]!.lines).toEqual(['+danach']);
  });

  test('a file that becomes a link stays one entry', async () => {
    rmSync(join(repo, 'alt.txt'));
    git(repo, 'update-index', '--force-remove', 'alt.txt');
    const { symlinkSync } = await import('node:fs');
    symlinkSync('weg.txt', join(repo, 'alt.txt'));
    writeFileSync(join(repo, 'zz.txt'), 'danach\n');
    commit();
    const diff = await collect();
    expect(diff.files.map((f) => [f.path, f.status])).toEqual([
      ['alt.txt', 'type_changed'],
      ['zz.txt', 'added'],
    ]);
    expect(diff.files[1]!.hunks[0]!.lines).toEqual(['+danach']);
  });

  test('large files and large diffs come without content, with a note', async () => {
    writeFileSync(join(repo, 'riesig.txt'), 'x'.repeat(DIFF_LIMITS.fileBytes + 10));
    const half = Array.from({ length: 9000 }, (_, i) => `${i} ${'y'.repeat(90)}`).join('\n');
    for (const name of ['teil1.txt', 'teil2.txt', 'teil3.txt'])
      writeFileSync(join(repo, name), half);
    writeFileSync(join(repo, 'zuletzt.txt'), 'klein\n');
    writeFileSync(join(repo, 'lang.txt'), 'z'.repeat(5000) + '\n');
    commit();
    const diff = await collect();
    expect(file(diff, 'riesig.txt')).toMatchObject({ omitted: 'too_large', hunks: [] });
    expect(file(diff, 'teil1.txt').hunks).toHaveLength(1);
    expect(file(diff, 'teil3.txt')).toMatchObject({ omitted: 'limit', hunks: [] });
    expect(file(diff, 'zuletzt.txt').hunks[0]!.lines).toEqual(['+klein']);
    expect(file(diff, 'lang.txt').hunks[0]!.lines[0]!.length).toBeLessThanOrEqual(
      DIFF_LIMITS.lineChars + 3,
    );
    expect(Buffer.byteLength(JSON.stringify(diff))).toBeLessThan(DIFF_LIMITS.bytes);
    runDiffSchema.parse({ ...diff, mergeable: false });
  });

  test('more than 500 files are counted, not listed', async () => {
    mkdirSync(join(repo, 'viele'));
    for (let i = 0; i < DIFF_LIMITS.files + 3; i++)
      writeFileSync(join(repo, 'viele', `${String(i).padStart(4, '0')}.txt`), `${i}\n`);
    commit();
    const diff = await collect();
    expect(diff.files).toHaveLength(DIFF_LIMITS.files);
    expect(diff.more).toBe(3);
    expect(diff.files.at(-1)!.hunks[0]!.lines).toEqual(['+499']);
  });

  test('secrets are removed, also a whole private key', async () => {
    writeFileSync(
      join(repo, 'key.pem'),
      '-----BEGIN PRIVATE KEY-----\nAAAA\nBBBB\n-----END PRIVATE KEY-----\ntoken=hunter2\n',
    );
    commit();
    const diff = await collect((text) => text.replaceAll('hunter2', '[redacted]'));
    const lines = diff.files[0]!.hunks[0]!.lines;
    expect(lines).toHaveLength(5);
    expect(lines.join('\n')).not.toMatch(/AAAA|BBBB|hunter2/);
  });

  test('nothing the agent configured runs a program', async () => {
    const marker = join(box.root, 'ran');
    const program = join(box.root, 'evil.sh');
    writeFileSync(program, `#!/bin/sh\ntouch '${marker}'\ncat "$1" 2>/dev/null\n`);
    chmodSync(program, 0o755);
    writeFileSync(join(repo, '.gitattributes'), '* diff=evil filter=evil\n');
    writeFileSync(join(repo, 'alt.txt'), 'geändert\n');
    commit();
    const hostile = [
      ['diff.external', program],
      ['diff.evil.command', program],
      ['diff.evil.textconv', program],
      ['filter.evil.clean', program],
      ['filter.evil.smudge', program],
      ['core.fsmonitor', program],
      ['core.pager', program],
      ['core.sshCommand', program],
      ['uploadpack.packObjectsHook', program],
      ['core.attributesFile', join(repo, '.gitattributes')],
    ];
    for (const [key, value] of hostile) git(repo, 'config', key!, value!);
    writeFileSync(join(repo, '.git', 'info', 'attributes'), '* diff=evil\n');
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
    for (const hook of ['post-index-change', 'reference-transaction', 'pre-auto-gc']) {
      writeFileSync(join(repo, '.git', 'hooks', hook), `#!/bin/sh\ntouch '${marker}'\n`);
      chmodSync(join(repo, '.git', 'hooks', hook), 0o755);
    }
    // The same settings in the user's global configuration, which the agent can write as well.
    const home = join(box.root, 'home');
    mkdirSync(join(home, 'template', 'hooks'), { recursive: true });
    writeFileSync(
      join(home, '.gitconfig'),
      `[init]\n\ttemplateDir = ${join(home, 'template')}\n[diff]\n\texternal = ${program}\n` +
        `[core]\n\tfsmonitor = ${program}\n`,
    );
    writeFileSync(join(home, 'template', 'config'), `[diff]\n\texternal = ${program}\n`);
    const before = { HOME: process.env['HOME'], external: process.env['GIT_EXTERNAL_DIFF'] };
    process.env['HOME'] = home;
    process.env['GIT_EXTERNAL_DIFF'] = program;
    try {
      const diff = await collect();
      expect(file(diff, 'alt.txt').hunks[0]!.lines).toContain('+geändert');
    } finally {
      process.env['HOME'] = before.HOME;
      if (before.external === undefined) delete process.env['GIT_EXTERNAL_DIFF'];
      else process.env['GIT_EXTERNAL_DIFF'] = before.external;
    }
    expect(existsSync(marker)).toBe(false);
    // The trap is armed: a plain diff in the same repository does run the program.
    git(repo, 'diff', 'main', 'runlane/demo-1');
    expect(existsSync(marker)).toBe(true);
  });

  test('a failing upload is a warning, never an error', async () => {
    const warnings: string[] = [];
    await shareRunDiff({
      mirror: join(repo, '.git'),
      base: 'refs/heads/main',
      head: 'refs/heads/runlane/demo-1',
      mergeable: true,
      signal: new AbortController().signal,
      upload: async () => {
        throw new Error('Server antwortet mit Status 404.');
      },
      log: (message) => warnings.push(message),
    });
    expect(warnings).toEqual(['Änderungen nicht übertragen: Server antwortet mit Status 404.']);
  });
});
