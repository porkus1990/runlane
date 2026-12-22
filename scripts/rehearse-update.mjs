/** Test the packaged update and rollback commands offline with disposable keys and data. */
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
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
import { RUNNER_PROTOCOL_VERSION } from '../packages/shared/src/protocol/runner-v1.ts';

if (!process.argv[2]) throw new Error('Provide the path to a locally built Solo archive.');
const dir = mkdtempSync(join(tmpdir(), 'runlane-update-test-'));
try {
  const prior = join(dir, 'prior'),
    candidate = join(dir, 'candidate'),
    data = join(dir, 'data');
  const archive = join(dir, 'release.tar.gz'),
    pub = join(dir, 'trusted-public');
  copyFileSync(resolve(process.argv[2]), archive);
  mkdirSync(prior);
  execFileSync('tar', ['-xzf', archive, '-C', prior]);
  const manifest = join(prior, 'apps/server/package.json');
  const installed = JSON.parse(readFileSync(manifest, 'utf8'));
  const version = installed.version;
  // Simulate older version metadata in the private copy only. No historic binary is claimed.
  writeFileSync(manifest, JSON.stringify({ ...installed, version: '0.0.0' }));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(pub, publicKey.export({ format: 'pem', type: 'spki' }));
  const info = Buffer.from(
    JSON.stringify({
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
      WERKBANK_DATA: data,
      WERKBANK_LOG_LEVEL: 'error',
    },
    encoding: 'utf8',
    timeout: 180000,
  };
  const command = ['deploy/solo/update.mjs', archive, pub, candidate];
  const interrupted = spawnSync(runtimePath(prior), command, { ...options, timeout: 100 });
  assert.equal(interrupted.error?.code, 'ETIMEDOUT');
  assert.equal(existsSync(candidate), false);
  assert.equal(readFileSync(attachment, 'utf8'), 'snapshot');
  const t = performance.now();
  execFileSync(runtimePath(prior), command, options);
  const stagedMs = Math.round(performance.now() - t);
  const report = JSON.parse(readFileSync(join(candidate, 'upgrade.json'), 'utf8'));
  assert.equal(report.to, version);
  assert.equal(existsSync(join(report.snapshot, 'master.key')), false);
  writeFileSync(attachment, 'after');
  const start = performance.now();
  execFileSync(
    runtimePath(prior),
    ['apps/server/src/main.ts', 'restore', report.snapshot, '--require-key'],
    options,
  );
  assert.equal(readFileSync(attachment, 'utf8'), 'snapshot');
  const restored = openDatabase(file);
  assert.equal(createRepositories(restored).secrets.list().length, 1);
  restored.$client.close();
  console.log(
    JSON.stringify({
      version,
      stagedMs,
      rollbackMs: Math.round(performance.now() - start),
      signer: 'ephemeral',
      prior: 'same binary, simulated version',
      interruption: 'process timeout during start',
      postSnapshotChangesExcluded: 1,
    }),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
