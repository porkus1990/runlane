/** Side-by-side preparation. Never point a second server at the live database. */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createPublicKey } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rehearseTransfer } from '../../apps/server/src/backup/transfer.ts';
import { DATA_FOLDERS, DATABASE_FILE } from '../../apps/server/src/backup/files.ts';
import { verifyUpdate } from './verify.mjs';
import { dataDir, packageRoot, runtimePath } from './paths.mjs';
import { prepareWindowsLinks } from './windows-links.mjs';
import { verifyPackageContents } from './inventory.mjs';

const version = (root) =>
  JSON.parse(readFileSync(join(root, 'apps/server/package.json'), 'utf8')).version;
const reserve = 64 * 1024 * 1024;
const trustedKey = 'solo-update-public.pem';

export function pinUpdateKey(source) {
  const key = createPublicKey(readFileSync(source));
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Use an Ed25519 publisher public key.');
  const pem = key.export({ type: 'spki', format: 'pem' });
  const directory = dataDir();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const target = join(directory, trustedKey);
  try {
    writeFileSync(target, pem, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (pem !== readFileSync(target, 'utf8'))
      throw new Error('A different publisher key is already pinned.', { cause: error });
  }
  return target;
}

function sizeOnDisk(path) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry?.isDirectory())
    return readdirSync(path).reduce((sum, child) => sum + sizeOnDisk(join(path, child)), 0);
  return entry?.isFile() ? entry.size : 0;
}

function includes(root, path) {
  const child = relative(root, path);
  return !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep);
}

function restore(root, directory, source, trialEnvironment) {
  execFileSync(
    runtimePath(root),
    [join(root, 'apps/server/src/main.ts'), 'restore', source, '--require-key'],
    {
      cwd: root,
      env: { ...(trialEnvironment ?? process.env), RUNLANE_DATA: directory },
      timeout: trialEnvironment ? 120_000 : undefined,
      stdio: 'inherit',
    },
  );
}

export function checkSpace(path, minBytes, getSpace = statfsSync) {
  const { bavail, bsize } = getSpace(path);
  if (bavail * bsize < minBytes) throw new Error('Insufficient free space');
}

export async function stageUpdate(archive, key, target) {
  const location = dataDir();
  if (!['runlane.db', 'werkbank.db'].some((name) => existsSync(join(location, name))))
    throw new Error('Select an existing installation with RUNLANE_DATA');
  const directory = realpathSync(location);
  const pinned = join(directory, trustedKey);
  if (!key && !existsSync(pinned))
    throw new Error('First pin a publisher key with runlane update trust PUBLIC_KEY.');
  if (key && existsSync(pinned)) {
    const pinnedKey = createPublicKey(readFileSync(pinned)).export({ type: 'spki', format: 'der' });
    const requested = createPublicKey(readFileSync(key)).export({ type: 'spki', format: 'der' });
    if (!pinnedKey.equals(requested))
      throw new Error('The requested key differs from the pinned publisher key.');
  }
  const installed = version(packageRoot);
  if (existsSync(target)) throw new Error('The target directory must be new');
  const parent = realpathSync(dirname(target));
  if (includes(directory, parent) || includes(realpathSync(packageRoot), parent))
    throw new Error('Use a new package directory outside your data and current package');
  const archiveSize = statSync(archive).size;
  checkSpace(parent, reserve + archiveSize);
  const scratch = mkdtempSync(join(parent, '.runlane-update-'));
  let trial;
  try {
    const copy = join(scratch, 'payload');
    copyFileSync(archive, copy);
    const meta = await verifyUpdate({
      archive: copy,
      key: key ?? pinned,
      manifest: archive + '.json',
      signature: archive + '.sig',
      installed,
    });
    const snapshotSize = [DATABASE_FILE, `${DATABASE_FILE}-wal`, ...DATA_FOLDERS].reduce(
      (sum, name) => sum + sizeOnDisk(join(directory, name)),
      0,
    );
    const sameVolume = statSync(parent).dev === statSync(directory).dev;
    checkSpace(
      parent,
      reserve + (meta.unpacked_bytes ?? archiveSize) + snapshotSize * (sameVolume ? 2 : 0),
    );
    if (!sameVolume) checkSpace(directory, reserve + snapshotSize * 2);
    const candidate = join(scratch, 'release');
    mkdirSync(candidate, { mode: 0o700 });
    execFileSync('tar', ['-xf', copy, '-C', candidate], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    });
    if (meta.inventory) verifyPackageContents(candidate, meta);
    prepareWindowsLinks(candidate);
    const next = version(candidate);
    if (next !== meta.version) throw new Error('Version differs from signed manifest');
    const node = runtimePath(candidate);
    if (
      !existsSync(join(candidate, 'apps/runner/dist/runlane-runner.mjs')) ||
      !existsSync(join(candidate, 'apps/web/dist/index.html'))
    )
      throw new Error('Incomplete release');
    const env = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      RUNLANE_MASTER_KEY: process.env.RUNLANE_MASTER_KEY,
      RUNLANE_LOG_LEVEL: 'error',
    };
    const protocol = execFileSync(
      node,
      [
        '--input-type=module',
        '-e',
        "import { RUNNER_PROTOCOL_VERSION as version } from './packages/shared/src/protocol/runner-v1.ts'; console.log(version)",
      ],
      { cwd: candidate, env, encoding: 'utf8' },
    ).trim();
    if (protocol !== String(meta.protocol))
      throw new Error('Runner protocol differs from signed manifest');
    const proof = await rehearseTransfer(
      directory,
      join(directory, 'backups'),
      process.env.RUNLANE_MASTER_KEY || null,
    );
    trial = mkdtempSync(join(directory, 'solo-update-trial-'));
    const localKey = join(directory, 'master.key');
    if (!env.RUNLANE_MASTER_KEY && existsSync(localKey))
      copyFileSync(localKey, join(trial, 'master.key'));
    // Only the disposable copy is migrated, with no background services running.
    restore(candidate, trial, proof.snapshot, env);
    const report = {
      schema: 1,
      from: installed,
      fromDirectory: realpathSync(packageRoot),
      dataDirectory: directory,
      to: next,
      protocol: meta.protocol,
      snapshot: proof.snapshot,
      validatedAt: new Date().toISOString(),
    };
    writeFileSync(join(candidate, 'upgrade.json'), JSON.stringify(report, null, 2), {
      mode: 0o600,
    });
    renameSync(candidate, target);
    return report;
  } finally {
    if (trial) rmSync(trial, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function rollback(confirm) {
  const report = JSON.parse(readFileSync(join(packageRoot, 'upgrade.json'), 'utf8'));
  const directory = realpathSync(dataDir());
  if (
    report.schema !== 1 ||
    report.dataDirectory !== directory ||
    report.to !== version(packageRoot) ||
    report.fromDirectory === realpathSync(packageRoot) ||
    version(report.fromDirectory) !== report.from ||
    !includes(realpathSync(join(directory, 'backups')), realpathSync(report.snapshot))
  )
    throw new Error('The update record does not match this installation and its backup');
  if (confirm) {
    restore(report.fromDirectory, directory, report.snapshot);
    console.log(`Start Runlane ${report.from} from ${report.fromDirectory}.`);
  } else {
    console.log(`Rollback to ${report.from} using ${report.snapshot}.`);
    console.log('Pause scheduling, account for external actions, and stop Runlane and autostart.');
    console.log(
      'Use runlane rollback --confirm to restore. The restore keeps later data separately.',
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [archive, key, target] = process.argv.slice(2);
  if (!archive || !key || !target || process.argv.length !== 5)
    throw new Error('Usage: update.mjs ARCHIVE PINNED_PUBLIC_KEY NEW_DIRECTORY');
  console.log(JSON.stringify(await stageUpdate(resolve(archive), resolve(key), resolve(target))));
}
