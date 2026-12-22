/** Local exercise with two approved preloaded image IDs. No ports, registry or user data. */
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { localDocker, docker } from './docker.mjs';
import { statfsSync } from 'node:fs';
import { testRelease } from './release.mjs';

const [previous, next] = process.argv.slice(2);
if (!previous || !next || previous === next)
  throw new Error('Provide two distinct local sha256 image IDs');
const adapter = localDocker([previous, next]);
const storage = statfsSync(process.cwd());
if ((await docker(['info', '--format', '{{.Driver}}'])) === 'vfs') {
  // A vfs daemon copies complete filesystems per container including stopped ones.
  const bytes = await Promise.all(
    [previous, next].map((image) => docker(['image', 'inspect', '--format', '{{.Size}}', image])),
  );
  const largest = Math.max(...bytes.map(Number));
  if (!Number.isSafeInteger(largest) || storage.bavail * storage.bsize < 6 * largest + 2 ** 30)
    throw new Error('rehearsal.insufficient_space');
}
const log = (row) => console.log(JSON.stringify(row));
log({
  label: adapter.label,
  capabilities: adapter.capabilities,
  external: false,
  evidence: 'synthetic PR and two roles, real local Docker images and health probes',
});
let revision,
  injected = false,
  testId;
const realStart = adapter.start;
adapter.start = async (image, role) => {
  const slot = await realStart(image, role);
  if (image === next && role === 'test') testId = slot.id;
  return slot;
};
const release = testRelease(adapter, {
  current: () => revision,
  record: log,
  delay: async (ms) => {
    if (testId && !injected) {
      await adapter.stopForTest(testId);
      injected = true;
      log({ injected: 'stopped isolated candidate', at: Date.now() });
    }
    await delay(ms);
  },
});
try {
  for (const image of [previous, next]) {
    revision = {
      project: 'local',
      repository: 'synthetic/rehearsal',
      pr: 1,
      head: createHash('sha1')
        .update('fixture-' + image)
        .digest('hex'),
      configuration: 'synthetic-1',
      image,
      open: true,
      checks: 'success',
    };
    const { deployment } = await release.prepare(revision, 'requester');
    await release.preview(deployment.id);
    await release.approve(deployment.id, {
      key: deployment.key,
      target: 'isolated-test',
      actor: 'reviewer',
      canPromote: true,
      allowRollback: true,
      migrationCompatible: true,
    });
    const result = await release.promote(deployment.id, 'reviewer');
    if (
      result.deployment.state !== (image === previous ? 'healthy' : 'rolled_back') ||
      result.active !== previous
    )
      throw new Error('rehearsal.unexpected_target');
    await release.retire(deployment.id);
  }
  if (!injected) throw new Error('rehearsal.no_outage');
} finally {
  await release.close();
  log({ cleanup: 'complete', at: Date.now() });
}
