import { test } from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyUpdate, archiveDigest } from './verify.mjs';
import { checkSpace } from './update.mjs';
import {
  digestBytes,
  inventoryFiles,
  inventoryPath,
  targetPath,
  verifyPackageContents,
} from './inventory.mjs';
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
  issue({ arch: process.arch === 'x64' ? 'arm64' : 'x64' });
  await assert.rejects(check, /platform/);
  issue({ archive_bytes: 1234 });
  await assert.rejects(check, /metadata/);
  issue({ notes: 'x'.repeat(16 * 1024) });
  await assert.rejects(check, /metadata/);
  issue({
    revision: 'a'.repeat(40),
    inventory: { path: '../files.json', bytes: 42, sha256: 'a'.repeat(64) },
  });
  await assert.rejects(check, /metadata/);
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

test('the inventory authenticates all extracted files and the target metadata', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'runlane-inventory-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'deploy', 'solo'), { recursive: true });
  const target = {
    version: '0.3.0',
    protocol: 1,
    revision: 'a'.repeat(40),
    platform: process.platform,
    arch: process.arch,
  };
  writeFileSync(join(root, targetPath), JSON.stringify(target));
  const dependency = join(root, 'native dependency ü.node');
  writeFileSync(dependency, 'fixture');
  const bytes = Buffer.from(JSON.stringify({ schema: 1, files: inventoryFiles(root) }));
  const release = {
    ...target,
    inventory: { path: inventoryPath, bytes: bytes.length, sha256: digestBytes(bytes) },
  };
  writeFileSync(join(root, inventoryPath), bytes);
  verifyPackageContents(root, release);
  assert.throws(
    () => verifyPackageContents(root, { ...release, revision: 'b'.repeat(40) }),
    /revision/,
  );
  writeFileSync(dependency, 'changed');
  assert.throws(() => verifyPackageContents(root, release), /files differ/);
  writeFileSync(join(root, inventoryPath), Buffer.alloc(bytes.length));
  assert.throws(() => verifyPackageContents(root, release), /Damaged Solo file inventory/);
});
