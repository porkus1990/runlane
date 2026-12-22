/** Build a relocatable Solo archive using the target host's installed production dependencies. */
import { spawnSync } from 'node:child_process';
import {
  constants,
  copyFileSync,
  chmodSync,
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
import { prepareWindowsLinks } from './windows-links.mjs';
import { archiveDigest } from './verify.mjs';
import { RUNNER_PROTOCOL_VERSION } from '../../packages/shared/src/protocol/runner-v1.ts';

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
const windows = process.platform === 'win32';
const artifact = `runlane-${version}-${process.platform}-${process.arch}.${windows ? 'zip' : 'tar.gz'}`;
const outputDir = resolve(output);
const stage = mkdtempSync(join(tmpdir(), 'runlane-package-'));
const copied = new Set();
const packageDirectories = new Set();
const productionLinks = new Set();
const windowsLinks = [];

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
  if (windows) windowsLinks.push([path.split(sep).join('/'), target.split(sep).join('/')]);
  else symlinkSync(relative(dirname(source), resolved), destination, 'dir');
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

function treeSize(directory) {
  return readdirSync(directory, { withFileTypes: true }).reduce((bytes, entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return bytes + treeSize(path);
    return bytes + (entry.isFile() ? lstatSync(path).size : 0);
  }, 0);
}

function desktopLaunchers() {
  const launchers = [
    ['Runlane Start', ['start']],
    ['Runlane Runner', ['runner', 'setup']],
    ['Runlane Autostart', ['service', 'install']],
  ];
  if (windows) {
    launchers.push(['Runlane Codex Login', ['runner', 'login', 'codex']]);
    launchers.push(['Runlane Claude Login', ['runner', 'login', 'claude']]);
  }
  for (const [name, commands] of launchers) {
    const args = commands.join(' ');
    if (windows) {
      const runtime = String.raw`%~dp0runtime\node.exe`;
      const launcher = String.raw`%~dp0deploy\solo\launch.mjs`;
      writeFileSync(
        join(stage, name + '.cmd'),
        `@echo off\r\n"${runtime}" "${launcher}" ${args}\r\nset "runlane_result=%errorlevel%"\r\nif not "%runlane_result%"=="0" pause\r\nexit /b %runlane_result%\r\n`,
      );
    } else {
      const extension = process.platform === 'darwin' ? '.command' : '.sh';
      const withTerminal =
        process.platform === 'linux' && commands[0] !== 'start'
          ? `if [ ! -t 0 ] && [ -n "\${DISPLAY:-}\${WAYLAND_DISPLAY:-}" ] && [ -z "\${RUNLANE_LAUNCH_IN_TERMINAL:-}" ]; then
  export RUNLANE_LAUNCH_IN_TERMINAL=1
  launcher="$PWD/\${0##*/}"
  if command -v gnome-terminal >/dev/null 2>&1; then exec gnome-terminal -- "$launcher"; fi
  if command -v kgx >/dev/null 2>&1; then exec kgx -- "$launcher"; fi
  if command -v konsole >/dev/null 2>&1; then exec konsole -e "$launcher"; fi
  if command -v x-terminal-emulator >/dev/null 2>&1; then exec x-terminal-emulator -e "$launcher"; fi
fi
`
          : '';
      writeFileSync(
        join(stage, name + extension),
        `#!/bin/sh\ncd -- "$(dirname -- "$0")" || exit 1\n${withTerminal}./runlane ${args}\nstatus=$?\nif [ "$status" != 0 ] && [ -t 0 ]; then\n  printf 'Press Return to close.\\n'\n  read -r line\nfi\nexit "$status"\n`,
        { mode: 0o755 },
      );
    }
  }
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
    'deploy/enterprise/runner-account.sh',
    'deploy/solo',
    'deploy/windows/install-runner.ps1',
  ]) {
    copyTree(path);
  }
  copyFileSync(join(root, 'deploy/solo/runlane'), join(stage, 'runlane'));
  copyFileSync(join(root, 'deploy/solo/runlane.cmd'), join(stage, 'runlane.cmd'));
  desktopLaunchers();
  const runtime = runtimePath(stage);
  mkdirSync(dirname(runtime), { recursive: true });
  copyFileSync(process.execPath, runtime, constants.COPYFILE_FICLONE);
  if (!windows) chmodSync(runtime, 0o755);
  const runtimeLicense =
    process.env.RUNLANE_NODE_LICENSE ||
    [
      join(dirname(process.execPath), 'LICENSE'),
      join(dirname(process.execPath), '..', 'LICENSE'),
    ].find(existsSync);
  if (runtimeLicense) copyFileSync(runtimeLicense, join(stage, 'runtime/LICENSE'));
  else if (process.env.RUNLANE_RELEASE === '1')
    throw new Error(
      'Node.js license file unavailable. Supply RUNLANE_NODE_LICENSE for distribution.',
    );
  else
    console.warn('Node.js license file unavailable. Supply RUNLANE_NODE_LICENSE for distribution.');
  const revision = spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).stdout?.trim();
  if (/^[0-9a-f]{40}$/.test(revision ?? ''))
    writeFileSync(join(stage, 'deploy/solo/revision'), revision + '\n');

  mkdirSync(outputDir, { recursive: true });
  const archive = join(outputDir, artifact);
  if (existsSync(archive) || existsSync(archive + '.json'))
    throw new Error(`Release already exists: ${archive}`);
  temporaryArchive = join(outputDir, `.${artifact}.${process.pid}.tmp`);
  // Windows can create directory junctions as a regular user after extraction. The ZIP itself
  // contains only ordinary files and directories so Explorer can extract it without Developer Mode.
  if (windows) {
    writeFileSync(join(stage, 'deploy/solo/windows-links.json'), JSON.stringify(windowsLinks));
    const literal = (value) => "'" + value.replaceAll("'", "''") + "'";
    const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory(${literal(stage)},${literal(temporaryArchive)})`;
    run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ]);
    prepareWindowsLinks(stage);
  }
  // Fail packaging before publishing if the relocated native modules fail to load.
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
  if (!windows) run('tar', ['-czf', temporaryArchive, '-C', stage, '.']);
  const metadata = {
    schema: 1,
    version,
    protocol: RUNNER_PROTOCOL_VERSION,
    platform: process.platform,
    arch: process.arch,
    sha256: await archiveDigest(temporaryArchive),
    unpacked_bytes: treeSize(stage),
  };
  renameSync(temporaryArchive, archive);
  writeFileSync(archive + '.json', JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx' });
  console.log(archive);
} finally {
  if (temporaryArchive) rmSync(temporaryArchive, { force: true });
  rmSync(stage, { recursive: true, force: true });
}
