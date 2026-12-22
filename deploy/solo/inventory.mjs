import { createHash } from 'node:crypto';
import { readlinkSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const inventoryPath = 'deploy/solo/files.json';
export const targetPath = 'deploy/solo/target.json';
export const releaseMetadataLimit = 16 * 1024;
const sha256 = /^[0-9a-f]{64}$/;

export function digestBytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function inventoryFiles(root) {
  const files = [];
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const location = join(directory, entry.name);
      const path = relative(root, location).split(sep).join('/');
      if (path === inventoryPath) continue;
      if (entry.isDirectory()) {
        walk(location);
      } else if (entry.isSymbolicLink()) {
        files.push({ path, link: readlinkSync(location) });
      } else if (entry.isFile()) {
        const bytes = readFileSync(location);
        files.push({ path, bytes: bytes.length, sha256: digestBytes(bytes) });
      } else {
        throw new Error(`Unsupported entry in Solo package: ${path}`);
      }
    }
  }
  walk(root);
  return files.sort((a, b) => (a.path === b.path ? 0 : a.path < b.path ? -1 : 1));
}

export function inventoryDescriptorIsValid(inventory) {
  return (
    inventory?.path === inventoryPath &&
    typeof inventory.sha256 === 'string' &&
    sha256.test(inventory.sha256) &&
    Number.isSafeInteger(inventory.bytes) &&
    inventory.bytes > 0
  );
}

export function verifyPackageContents(root, release) {
  const location = join(root, inventoryPath);
  const { inventory } = release;
  if (!inventoryDescriptorIsValid(inventory) || statSync(location).size !== inventory.bytes)
    throw new Error('Invalid Solo file inventory');
  const bytes = readFileSync(location);
  if (digestBytes(bytes) !== inventory.sha256) throw new Error('Damaged Solo file inventory');
  const expected = JSON.parse(bytes.toString('utf8'));
  const actual = inventoryFiles(root);
  if (expected.schema !== 1 || JSON.stringify(expected.files) !== JSON.stringify(actual))
    throw new Error('Solo package files differ from the inventory');
  const target = JSON.parse(readFileSync(join(root, targetPath), 'utf8'));
  for (const field of ['version', 'revision', 'platform', 'arch', 'protocol']) {
    if (target[field] !== release[field])
      throw new Error(`Solo package ${field} differs from the release manifest`);
  }
}
