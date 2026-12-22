/** Test the packaged update and rollback commands offline with disposable keys and data. */
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../packages/db/src/database.ts';
import { createRepositories } from '../packages/db/src/repositories/index.ts';
import { seal } from '../apps/server/src/vault/vault.ts';
import { archiveDigest } from '../deploy/solo/verify.mjs';
import { runtimePath } from '../deploy/solo/paths.mjs';
import { prepareWindowsLinks } from '../deploy/solo/windows-links.mjs';
import { RUNNER_PROTOCOL_VERSION } from '../packages/shared/src/protocol/runner-v1.ts';

if (!process.argv[2]) throw new Error('Provide the path to a locally built Solo archive.');
const dir = mkdtempSync(join(tmpdir(), 'runlane-update-test-'));
try {
  const prior = join(dir, 'prior'),
    candidate = join(dir, 'candidate'),
    data = join(dir, 'data');
  const archive = join(dir, 'release'),
    pub = join(dir, 'trusted-public');
  copyFileSync(resolve(process.argv[2]), archive);
  mkdirSync(prior);
  const previous = process.argv[3] && resolve(process.argv[3]);
  const release = JSON.parse(readFileSync(resolve(process.argv[2]) + '.json', 'utf8'));
  execFileSync('tar', ['-xf', previous || archive, '-C', prior]);
  prepareWindowsLinks(prior);
  const manifest = join(prior, 'apps/server/package.json');
  const installed = JSON.parse(readFileSync(manifest, 'utf8'));
  const version = previous ? release.version : installed.version;
  const from = previous ? installed.version : '0.0.0';
  if (!previous) writeFileSync(manifest, JSON.stringify({ ...installed, version: from }));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(pub, publicKey.export({ format: 'pem', type: 'spki' }));
  const info = Buffer.from(
    JSON.stringify({
      ...release,
      schema: 1,
      version,
      platform: process.platform,
      arch: process.arch,
      protocol: RUNNER_PROTOCOL_VERSION,
      sha256: await archiveDigest(archive),
    }),
  );
  writeFileSync(archive + '.json', info);
  writeFileSync(archive + '.sig', sign(null, info, privateKey));
  const file = join(data, 'werkbank.db');
  const db = openDatabase(file);
  const repos = createRepositories(db);
  const key = randomBytes(32);
  repos.settings.setValue('automation_paused', true);
  repos.projects.create({ name: 'Demo', slug: 'demo', sort: 'a' });
  repos.secrets.create(seal('test-only', { version: 1, key }));
  db.$client.close();
  writeFileSync(join(data, 'master.key'), key.toString('base64'), { mode: 0o600 });
  mkdirSync(join(data, 'attachments'));
  const attachment = join(data, 'attachments', 'example');
  writeFileSync(attachment, 'snapshot');
  const options = {
    cwd: prior,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TEMP: dir,
      TMPDIR: dir,
      WERKBANK_DATA: data,
      WERKBANK_LOG_LEVEL: 'error',
    },
    encoding: 'utf8',
    timeout: 180000,
  };
  const launcher = 'deploy/solo/launch.mjs';
  // The alpha.2 package only accepts the trusted key as a separate path.
  const legacy = previous && from === '0.1.0-alpha.2';
  if (!legacy) execFileSync(runtimePath(prior), [launcher, 'update', 'trust', pub], options);
  const command = legacy
    ? ['deploy/solo/update.mjs', archive, pub, candidate]
    : [launcher, 'update', archive, candidate];
  const interrupted = spawnSync(runtimePath(prior), command, { ...options, timeout: 100 });
  assert.equal(interrupted.error?.code, 'ETIMEDOUT');
  assert.equal(existsSync(candidate), false);
  assert.equal(readFileSync(attachment, 'utf8'), 'snapshot');
  const t = performance.now();
  execFileSync(runtimePath(prior), command, options);
  const stagedMs = Math.round(performance.now() - t);
  const report = JSON.parse(readFileSync(join(candidate, 'upgrade.json'), 'utf8'));
  assert.equal(report.to, version);
  assert.equal(report.from, from);
  assert.equal(existsSync(join(report.snapshot, 'master.key')), false);
  writeFileSync(attachment, 'after');
  if (!legacy) {
    const preview = execFileSync(runtimePath(candidate), [launcher, 'rollback'], {
      ...options,
      cwd: candidate,
    });
    assert.ok(preview.includes('Rollback to ' + from + ' '));
  }
  assert.equal(readFileSync(attachment, 'utf8'), 'after');
  const start = performance.now();
  if (legacy) {
    // Use the original release's documented restore command, never forge a new upgrade record.
    execFileSync(
      runtimePath(prior),
      ['apps/server/src/main.ts', 'restore', report.snapshot, '--require-key'],
      options,
    );
  } else
    execFileSync(runtimePath(candidate), [launcher, 'rollback', '--confirm'], {
      ...options,
      cwd: candidate,
    });
  assert.equal(readFileSync(attachment, 'utf8'), 'snapshot');
  const laterData = readdirSync(data).find((name) => name.startsWith('before-restore-'));
  assert.equal(readFileSync(join(data, laterData, 'attachments', 'example'), 'utf8'), 'after');
  const restored = openDatabase(file);
  assert.equal(createRepositories(restored).secrets.list().length, 1);
  restored.$client.close();
  console.log(
    JSON.stringify({
      version,
      stagedMs,
      rollbackMs: Math.round(performance.now() - start),
      signer: 'ephemeral',
      prior: previous ? from : 'same binary, simulated version',
      restore: legacy ? 'previous release CLI' : 'rollback launcher',
      interruption: 'process timeout during start',
      postSnapshotChangesExcluded: 1,
    }),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
