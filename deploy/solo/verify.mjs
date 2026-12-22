/** The public key must be pinned independently of the download. See docs/team-upgrade.md. */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { RUNNER_PROTOCOL_VERSION } from '../../packages/shared/src/protocol/runner-v1.ts';
import { compareVersions } from '../../apps/server/src/updates/feed.ts';
import { inventoryDescriptorIsValid, releaseMetadataLimit } from './inventory.mjs';

export async function archiveDigest(file) {
  const hash = createHash('sha256');
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest('hex');
}
export async function verifyUpdate({ archive, manifest, signature, key, installed }) {
  if (statSync(manifest).size > releaseMetadataLimit || statSync(signature).size !== 64)
    throw new Error('Invalid release metadata');
  const bytes = readFileSync(manifest);
  const publicKey = createPublicKey(readFileSync(key));
  if (
    publicKey.asymmetricKeyType !== 'ed25519' ||
    !verify(null, bytes, publicKey, readFileSync(signature))
  )
    throw new Error('Untrusted release');
  const release = JSON.parse(bytes.toString('utf8'));
  if (
    !release ||
    release.schema !== 1 ||
    typeof release.version !== 'string' ||
    (compareVersions(release.version, installed) ?? 0) <= 0
  )
    throw new Error('Not a newer release');
  if (
    release.platform !== process.platform ||
    release.arch !== process.arch ||
    release.protocol !== RUNNER_PROTOCOL_VERSION
  )
    throw new Error('Incompatible platform or runner protocol');
  if (
    typeof release.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(release.sha256) ||
    (release.unpacked_bytes !== undefined &&
      (!Number.isSafeInteger(release.unpacked_bytes) || release.unpacked_bytes <= 0)) ||
    (release.archive_bytes !== undefined && release.archive_bytes !== statSync(archive).size) ||
    (release.inventory !== undefined &&
      (!inventoryDescriptorIsValid(release.inventory) ||
        typeof release.revision !== 'string' ||
        !/^[0-9a-f]{40}$/.test(release.revision)))
  )
    throw new Error('Invalid release metadata');
  if ((await archiveDigest(archive)) !== release.sha256) throw new Error('Damaged release archive');
  return release;
}
