import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const versionPattern = /^0\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-alpha\.[1-9]\d*$/;
const revisionPattern = /^[a-f0-9]{40}$/;
const files = ['werkbank-image.tar', 'werkbank-runner.mjs', 'runner-account.sh'];
const legacyFiles = files.slice(0, 2);
const checksums = 'SHA256SUMS';
const manifestName = 'manifest.json';
const json = (value) => JSON.stringify(value, null, 2) + '\n';

function expected(version, revision) {
  assert.match(version, versionPattern);
  assert.match(revision, revisionPattern);
  return 'werkbank:alpha-' + version + '-' + revision;
}

async function hashFile(path) {
  const stat = await lstat(path);
  assert.ok(stat.isFile() && stat.size > 0, 'Expected a regular nonempty artifact');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { bytes: stat.size, sha256: hash.digest('hex') };
}

async function measurements(dir, files) {
  return Promise.all(files.map(async (name) => ({ name, ...(await hashFile(join(dir, name))) })));
}

function sums(entries) {
  return entries.map(({ name, sha256 }) => sha256 + '  ' + name + '\n').join('');
}

function validate(manifest) {
  assert.ok([1, 2].includes(manifest.schema));
  assert.equal(manifest.image, expected(manifest.version, manifest.revision));
  assert.match(manifest.platform, /^linux\/(amd64|arm64)$/);
  assert.deepEqual(
    manifest.files.map(({ name }) => name),
    manifest.schema === 1 ? legacyFiles : files,
  );
}

const [mode, dir, version, revision, platform] = process.argv.slice(2);
if (mode === '--self-test') {
  const valid = '0.1.0-alpha.1';
  const ref = 'a'.repeat(40);
  assert.equal(expected(valid, ref), 'werkbank:alpha-' + valid + '-' + ref);
  for (const invalid of ['latest', '0.1.0', 'v0.1.0-alpha.1', '../0.1.0-alpha.1', '0.1.0-alpha.0'])
    assert.throws(() => expected(invalid, ref));
  assert.throws(() => expected(valid, 'short'));
  console.log('Release metadata validation passed');
} else if (mode === 'tag') {
  console.log(expected(dir, version));
} else if (mode === 'write') {
  const manifest = {
    schema: 2,
    version,
    revision,
    platform,
    image: expected(version, revision),
    files: await measurements(dir, files),
  };
  validate(manifest);
  await writeFile(join(dir, checksums), sums(manifest.files), { flag: 'wx' });
  await writeFile(join(dir, manifestName), json(manifest), { flag: 'wx' });
} else if (mode === 'verify') {
  const manifest = JSON.parse(await readFile(join(dir, manifestName), 'utf8'));
  validate(manifest);
  const names = manifest.schema === 1 ? legacyFiles : files;
  assert.deepEqual((await readdir(dir)).sort(), [...names, manifestName, checksums].sort());
  if (version) assert.equal(manifest.version, version);
  if (revision) assert.equal(manifest.revision, revision);
  assert.deepEqual(await measurements(dir, names), manifest.files);
  assert.equal(await readFile(join(dir, checksums), 'utf8'), sums(manifest.files));
  console.log('Release checksums verified for ' + manifest.revision);
} else {
  throw new Error('Use tag, write, verify or --self-test');
}
