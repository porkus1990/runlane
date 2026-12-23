import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { assertRequiredTools, checkWorkspace } from './preflight.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'runlane-tools-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('guessed tools are reported, not enforced', () => {
  mkdirSync(join(dir, 'mobile', 'android', 'app'), { recursive: true });
  for (const file of ['mobile/pubspec.yaml', 'package.json', 'composer.json', 'pnpm-lock.yaml'])
    writeFileSync(join(dir, file), '');
  const found = checkWorkspace(dir, (tool) => tool === 'git');
  expect(found.missing.sort()).toEqual(
    ['adb', 'composer', 'dart', 'flutter', 'node', 'php', 'pnpm'].sort(),
  );
  expect(checkWorkspace(dir, () => true).missing).toEqual([]);
});

test('dependency folders do not count as projects', () => {
  mkdirSync(join(dir, 'vendor'));
  writeFileSync(join(dir, 'vendor', 'Cargo.toml'), '');
  expect(checkWorkspace(dir, () => false).tools).toEqual(['git']);
});

test('only declared tools stop a run', () => {
  expect(() => assertRequiredTools(undefined, () => false)).not.toThrow();
  expect(() => assertRequiredTools(['flutter', 'git'], (t) => t === 'git')).toThrow(/: flutter$/);
});
