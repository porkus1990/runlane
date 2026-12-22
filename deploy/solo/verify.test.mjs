import { test } from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyUpdate, archiveDigest } from './verify.mjs';
import { checkSpace } from './update.mjs';
test('only signed, intact upgrades for this platform and protocol are accepted', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'runlane-verify-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = join(dir, 'archive'),
    key = join(dir, 'public'),
    signature = archive + '.sig',
    manifest = archive + '.json';
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(key, publicKey.export({ format: 'pem', type: 'spki' }));
  writeFileSync(archive, 'fixture');
  const meta = {
    schema: 1,
    version: '0.3.0',
    protocol: 1,
    arch: process.arch,
    platform: process.platform,
    sha256: await archiveDigest(archive),
  };
  const issue = (patch = {}) => {
    const bytes = Buffer.from(JSON.stringify({ ...meta, ...patch }));
    writeFileSync(manifest, bytes);
    writeFileSync(signature, sign(null, bytes, privateKey));
  };
  const check = () => verifyUpdate({ archive, key, signature, manifest, installed: '0.2.0' });
  issue();
  assert.deepEqual(await check(), meta);
  issue({ protocol: 99 });
  await assert.rejects(check, /protocol/);
  issue({ version: '0.1.1' });
  await assert.rejects(check, /newer/);
  issue();
  writeFileSync(manifest, '{}');
  await assert.rejects(check, /Untrusted/);
  issue();
  writeFileSync(archive, 'broken');
  await assert.rejects(check, /Damaged/);
  assert.throws(() => checkSpace(dir, 64, () => ({ bavail: 0, bsize: 128 })), /space/);
});
