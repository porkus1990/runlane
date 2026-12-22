/** Build a relocatable Solo archive using the target host's installed production dependencies. */
import { spawnSync } from 'node:child_process';
import {
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { packageRoot, runtimePath } from './paths.mjs';

const output = process.argv[2];
if (!output || process.argv.length > 3)
  throw new Error('Usage: node deploy/solo/package.mjs NEW_OUTPUT_DIRECTORY');
if (
  !['linux', 'darwin', 'win32'].includes(process.platform) ||
  !['x64', 'arm64'].includes(process.arch)
) {
  throw new Error('Solo packaging supports Linux, macOS and Windows on x64 or arm64.');
}
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18))
  throw new Error('Build with Node.js 22.18 or later.');

const root = packageRoot;
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const version = readJson(join(root, 'apps/server/package.json')).version;
const artifact = `runlane-${version}-${process.platform}-${process.arch}.tar.gz`;
const outputDir = resolve(output);
const stage = mkdtempSync(join(tmpdir(), 'runlane-package-'));
const copied = new Set();
const packageDirectories = new Set();
const productionLinks = new Set();

function checkRelative(path) {
  if (!path || isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) {
    throw new Error(`Dependency is outside the checkout: ${path}`);
  }
  return path;
}

function copyTree(path) {
  if (copied.has(path)) return;
  const source = join(root, path);
  const target = join(stage, path);
  cpSync(source, target, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    verbatimSymlinks: true,
    filter: (entry) => !/\.test\.(?:[cm]?[jt]sx?)$/.test(entry),
  });
  copied.add(path);
}

function linkPackage(path) {
  if (productionLinks.has(path)) return;
  productionLinks.add(path);
  const source = join(root, path);
  const info = lstatSync(source);
  if (!info.isSymbolicLink()) {
    includeDependency(path);
    return;
  }
  const resolved = resolve(dirname(source), readlinkSync(source));
  const target = checkRelative(relative(root, resolved));
  const destination = join(stage, path);
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(relative(dirname(source), resolved), destination, 'dir');
  linkPackage(target);
}

function includeDependency(path) {
  if (packageDirectories.has(path)) return;
  packageDirectories.add(path);
  const segments = path.split(sep);
  if (segments[0] === 'node_modules' && segments[1] === '.pnpm' && segments[3] === 'node_modules') {
    // pnpm exposes resolved production dependencies and peers next to the package.
    copyTree(path);
    const modules = join(...segments.slice(0, 4));
    for (const entry of readdirSync(join(root, modules), { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (entry.name.startsWith('@') && entry.isDirectory()) {
        for (const name of readdirSync(join(root, modules, entry.name))) {
          linkPackage(join(modules, entry.name, name));
        }
      } else {
        linkPackage(join(modules, entry.name));
      }
    }
    return;
  }

  const file = join(path, 'package.json');
  const manifest = readJson(join(root, file));
  copyTree(file);
  for (const entry of ['src', 'drizzle', 'werkbank.plugin.json', 'ui.js']) {
    const candidate = join(path, entry);
    if (existsSync(join(root, candidate))) copyTree(candidate);
  }
  for (const name of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })) {
    const dependency = join(path, 'node_modules', name);
    if (existsSync(join(root, dependency))) linkPackage(dependency);
    else if (!manifest.optionalDependencies?.[name])
      throw new Error(`Missing installed production dependency: ${dependency}`);
  }
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}`);
}

let temporaryArchive;
try {
  if (
    !existsSync(join(root, 'apps/web/dist/index.html')) ||
    !existsSync(join(root, 'apps/runner/dist/werkbank-runner.mjs'))
  ) {
    throw new Error('Build apps/web and apps/runner before packaging.');
  }
  includeDependency(join('apps', 'server'));
  for (const plugin of readdirSync(join(root, 'plugins'), { withFileTypes: true })) {
    const path = join('plugins', plugin.name);
    if (
      plugin.isDirectory() &&
      !plugin.name.startsWith('_') &&
      existsSync(join(root, path, 'werkbank.plugin.json'))
    ) {
      includeDependency(path);
    }
  }
  for (const path of [
    'package.json',
    'LICENSE',
    'apps/web/dist',
    'apps/runner/dist/werkbank-runner.mjs',
    'docs/solo-install.md',
    'docs/solo-test.md',
    'docs/team-upgrade.md',
    'docs/betrieb.md',
    'docs/sicherheit.md',
    'deploy/enterprise/check-alerts.mjs',
    'deploy/solo',
  ]) {
    copyTree(path);
  }
  const accountSetup = join('deploy', 'enterprise', 'runner-account.sh');
  if (existsSync(join(root, accountSetup))) copyTree(accountSetup);
  copyFileSync(join(root, 'deploy/solo/runlane'), join(stage, 'runlane'));
  copyFileSync(join(root, 'deploy/solo/runlane.cmd'), join(stage, 'runlane.cmd'));
  const runtime = runtimePath(stage);
  mkdirSync(dirname(runtime), { recursive: true });
  copyFileSync(process.execPath, runtime, constants.COPYFILE_FICLONE);
  const runtimeLicense =
    process.env.RUNLANE_NODE_LICENSE ||
    [
      join(dirname(process.execPath), 'LICENSE'),
      join(dirname(process.execPath), '..', 'LICENSE'),
    ].find(existsSync);
  if (runtimeLicense) copyFileSync(runtimeLicense, join(stage, 'runtime/LICENSE'));
  else
    console.warn('Node.js license file unavailable. Supply RUNLANE_NODE_LICENSE for distribution.');
  const revision = spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).stdout?.trim();
  if (/^[0-9a-f]{40}$/.test(revision ?? ''))
    writeFileSync(join(stage, 'deploy/solo/revision'), revision + '\n');

  // Fail packaging before archiving if the relocated native modules fail to load.
  run(runtime, [
    '--input-type=module',
    '-e',
    `
    import { createRequire } from 'node:module';
    const require = createRequire(process.argv[1]);
    const db = new (require('better-sqlite3'))(':memory:');
    if (db.prepare('SELECT 1 AS ok').get().ok !== 1) process.exit(1);
    db.close();
    createRequire(process.argv[2])('@node-rs/argon2');
  `,
    join(stage, 'packages/db/package.json'),
    join(stage, 'apps/server/package.json'),
  ]);
  mkdirSync(outputDir, { recursive: true });
  const archive = join(outputDir, artifact);
  if (existsSync(archive)) throw new Error(`Archive already exists: ${archive}`);
  temporaryArchive = join(outputDir, `.${artifact}.${process.pid}.tmp`);
  run('tar', ['-czf', temporaryArchive, '-C', stage, '.']);
  renameSync(temporaryArchive, archive);
  console.log(archive);
} finally {
  if (temporaryArchive) rmSync(temporaryArchive, { force: true });
  rmSync(stage, { recursive: true, force: true });
}
