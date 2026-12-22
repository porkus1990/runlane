/** Side-by-side preparation. Never point a second server at the live database. */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rehearseTransfer } from '../../apps/server/src/backup/transfer.ts';
import { verifyUpdate } from './verify.mjs';
import { dataDir, packageRoot, runtimePath } from './paths.mjs';

export function checkSpace(path, minBytes, getSpace = statfsSync) {
  const { bavail, bsize } = getSpace(path);
  if (bavail * bsize < minBytes) throw new Error('Insufficient free space');
}

export async function stageUpdate(archive, key, target) {
  const directory = dataDir();
  const installed = JSON.parse(
    readFileSync(join(packageRoot, 'apps/server/package.json'), 'utf8'),
  ).version;
  const parent = dirname(target);
  if (existsSync(target)) throw new Error('The target directory must be new');
  if (!existsSync(join(directory, 'werkbank.db')))
    throw new Error('Select an existing installation with WERKBANK_DATA');
  checkSpace(parent, 64 * 1024 * 1024);
  const scratch = mkdtempSync(join(parent, '.runlane-update-'));
  try {
    const copy = join(scratch, 'payload.tar.gz');
    copyFileSync(archive, copy);
    const meta = await verifyUpdate({
      archive: copy,
      key,
      manifest: archive + '.json',
      signature: archive + '.sig',
      installed,
    });
    const candidate = join(scratch, 'release');
    mkdirSync(candidate, { mode: 0o700 });
    execFileSync('tar', ['-xzf', copy, '-C', candidate], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    });
    const next = JSON.parse(readFileSync(join(candidate, 'apps/server/package.json'), 'utf8'));
    if (next.version !== meta.version) throw new Error('Version differs from signed manifest');
    const node = runtimePath(candidate);
    const main = join(candidate, 'apps/server/src/main.ts');
    if (
      !existsSync(join(candidate, 'apps/runner/dist/werkbank-runner.mjs')) ||
      !existsSync(join(candidate, 'apps/web/dist/index.html'))
    )
      throw new Error('Incomplete release');
    const env = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      WERKBANK_DATA: join(scratch, 'trial'),
      WERKBANK_MASTER_KEY: process.env.WERKBANK_MASTER_KEY,
      WERKBANK_LOG_LEVEL: 'error',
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
      process.env.WERKBANK_MASTER_KEY || null,
    );
    mkdirSync(env.WERKBANK_DATA, { mode: 0o700 });
    const localKey = join(directory, 'master.key');
    if (!env.WERKBANK_MASTER_KEY && existsSync(localKey))
      copyFileSync(localKey, join(env.WERKBANK_DATA, 'master.key'));
    // Only the disposable copy is migrated, with no background services running.
    execFileSync(node, [main, 'restore', proof.snapshot, '--require-key'], {
      cwd: candidate,
      env,
      timeout: 120_000,
    });
    const report = {
      from: installed,
      to: next.version,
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
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [archive, key, target] = process.argv.slice(2);
  if (!archive || !key || !target)
    throw new Error('Usage: update.mjs ARCHIVE PINNED_PUBLIC_KEY NEW_DIRECTORY');
  console.log(JSON.stringify(await stageUpdate(resolve(archive), resolve(key), resolve(target))));
}
