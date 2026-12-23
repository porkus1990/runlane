import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { migrate } from './migrate-compose-override.mjs';

const script = fileURLToPath(new URL('./migrate-compose-override.mjs', import.meta.url));

const before = `# my settings, werkbank stays in this comment
services:
  werkbank: # local data
    image: werkbank:local
    environment:
      WERKBANK_PUBLIC_URL: https://board.example.org
      WERKBANK_MASTER_KEY: synthetic-secret
      WERKBANK_BACKUP:
      OTHER: \${WERKBANK_OTHER}
    volumes:
      - ./data:/data
  proxy:
    image: caddy:2
    environment:
      - WERKBANK_UNRELATED=1
    depends_on:
      - werkbank
volumes:
  werkbank_data: {}
`;

const after = `# my settings, werkbank stays in this comment
services:
  runlane: # local data
    image: runlane:local
    environment:
      RUNLANE_PUBLIC_URL: https://board.example.org
      RUNLANE_MASTER_KEY: synthetic-secret
      RUNLANE_BACKUP: \${WERKBANK_BACKUP}
      OTHER: \${WERKBANK_OTHER}
    volumes:
      - ./data:/data
  proxy:
    image: caddy:2
    environment:
      - WERKBANK_UNRELATED=1
    depends_on:
      - runlane
volumes:
  werkbank_data: {}
`;

test('renames service, image, variables and references and nothing else', () => {
  const result = migrate(before);
  assert.equal(result.text, after);
  assert.ok(result.changes.length >= 6);
  assert.equal(migrate(after).changes.length, 0, 'running it twice changes nothing');
});

test('the report never repeats a value', () => {
  assert.doesNotMatch(JSON.stringify(migrate(before).changes), /synthetic-secret|example\.org/);
});

test('list syntax, Windows line ends and a passed-through host variable', () => {
  const input =
    'services:\r\n  werkbank:\r\n    environment:\r\n    - WERKBANK_A=1\r\n    - "WERKBANK_B"\r\n';
  assert.equal(
    migrate(input).text,
    'services:\r\n  runlane:\r\n    environment:\r\n    - RUNLANE_A=1\r\n    - "RUNLANE_B=${WERKBANK_B}"\r\n',
  );
});

test('a variable that already has its new name is left alone and reported', () => {
  const input =
    'services:\n  runlane:\n    environment:\n      RUNLANE_A: new\n      WERKBANK_A: old\n';
  const result = migrate(input);
  assert.equal(result.text, input);
  assert.match(result.warnings.join(), /WERKBANK_A/);
});

test('both service names at once are refused', () => {
  assert.throws(() => migrate('services:\n  werkbank:\n    image: a\n  runlane:\n    image: b\n'));
});

test('dry run by default; --write keeps a backup and never overwrites one', () => {
  const folder = mkdtempSync(join(tmpdir(), 'runlane-override-'));
  const file = join(folder, 'docker-compose.override.yml');
  try {
    writeFileSync(file, before);
    const run = (...args) => execFileSync('node', [script, file, ...args], { encoding: 'utf8' });
    const preview = run();
    assert.match(preview, /WERKBANK_PUBLIC_URL -> RUNLANE_PUBLIC_URL/);
    assert.doesNotMatch(preview, /synthetic-secret/);
    assert.equal(readFileSync(file, 'utf8'), before);
    run('--write');
    assert.equal(readFileSync(file, 'utf8'), after);
    assert.equal(readFileSync(file + '.bak', 'utf8'), before);
    writeFileSync(file, before);
    run('--write');
    assert.equal(readdirSync(folder).filter((name) => name.includes('.bak')).length, 2);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
