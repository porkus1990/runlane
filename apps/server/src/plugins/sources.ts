/**
 * Where plugins come from (PLAN 9.3): `plugins/` of the repository, a local folder, an npm package
 * or a git repository pinned to a commit. Downloads land in `<data>/plugins/` and no install script
 * of theirs is ever run.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  realpathSync,
  statSync,
  mkdtempSync,
  writeFileSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { manifestFileIn } from '@runlane/plugin-sdk';
import { AppError } from '../errors.ts';
import { readEnv } from '../env.ts';

const run = promisify(execFile);

export type PluginSource = 'builtin' | 'local-path' | 'npm' | 'git';

export interface PluginPaths {
  builtinDir: string;
  /** `<data>/plugins` */
  downloadDir: string;
}

/** Folder whose content defines the plugin's code; for npm this includes the dependencies. */
export function codeRoot(paths: PluginPaths, source: PluginSource, location: string): string {
  return source === 'npm'
    ? downloadFolder(paths, source, location)
    : pluginDir(paths, source, location);
}

/**
 * The canonical form of a local plugin folder: absolute, no `..`, symlinks resolved, a directory,
 * and not inside the data directory (nothing the server wrote itself is a plugin).
 */
export function canonicalLocalPath(location: string, dataDir: string): string {
  if (!isAbsolute(location) || location.split(/[\\/]/).includes('..')) {
    throw invalid('Bitte einen absoluten Ordner ohne „..“ angeben.');
  }
  let real: string;
  try {
    real = realpathSync(location);
    if (!statSync(real).isDirectory()) throw new Error('not a directory');
  } catch {
    throw invalid('Bitte einen vorhandenen absoluten Ordner angeben.');
  }
  let data = resolve(dataDir);
  try {
    data = realpathSync(dataDir);
  } catch {
    // The data directory is created at startup; compare the plain path if it is missing.
  }
  const inside = relative(data, real);
  if (inside === '' || (inside !== '..' && !inside.startsWith('..' + sep) && !isAbsolute(inside))) {
    throw invalid('Ein Plugin darf nicht im Datenverzeichnis liegen.');
  }
  return real;
}

// Exact versions and full commit ids only: what was confirmed is what runs.
const NPM_SPEC =
  /^((?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*)@(\d+\.\d+\.\d+[\w.+-]*)$/;
const GIT_SPEC = /^((?:https|ssh|file):\/\/[^\s#]+)#([0-9a-f]{40})$/;

const invalid = (message: string) => new AppError(400, 'plugins.invalid_location', message);

/** Ids of the plugins shipped with the repository; `_template` and hidden folders are not listed. */
export function builtinIds({ builtinDir }: PluginPaths): string[] {
  if (!existsSync(builtinDir)) return [];
  return readdirSync(builtinDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^[a-z]/.test(e.name))
    .map((e) => e.name)
    .filter((name) => manifestFileIn(join(builtinDir, name)) !== undefined)
    .sort();
}

const downloadFolder = (paths: PluginPaths, source: PluginSource, location: string) =>
  join(
    paths.downloadDir,
    `${source}-${createHash('sha256').update(location).digest('hex').slice(0, 16)}`,
  );

/** Folder of a plugin that has been fetched before. */
export function pluginDir(paths: PluginPaths, source: PluginSource, location: string): string {
  switch (source) {
    case 'builtin':
      return join(paths.builtinDir, location);
    case 'local-path':
      return location;
    case 'git':
      return downloadFolder(paths, source, location);
    case 'npm': {
      const name = NPM_SPEC.exec(location)?.[1];
      if (!name) throw invalid('Bitte als „paket@1.2.3“ angeben.');
      return join(downloadFolder(paths, source, location), 'node_modules', name);
    }
  }
}

/** Removes a download; never touches built-in or local folders. */
export function removeDownload(paths: PluginPaths, source: PluginSource, location: string): void {
  if (source === 'npm' || source === 'git') {
    rmSync(downloadFolder(paths, source, location), { recursive: true, force: true });
  }
}

/** Child processes of the fetch get no Runlane secrets. */
function fetchEnv(): Record<string, string> {
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: '0' };
  for (const key of ['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'SystemRoot', 'LANG']) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return { ...env, GIT_ALLOW_PROTOCOL: 'https:ssh:file' };
}

async function command(file: string, args: string[], cwd: string): Promise<void> {
  try {
    await run(file, args, { cwd, env: fetchEnv(), timeout: 5 * 60_000 });
  } catch (error) {
    const output = String((error as { stderr?: string }).stderr ?? (error as Error).message);
    throw new AppError(422, 'plugins.fetch_failed', 'Das Plugin ließ sich nicht laden.', {
      output: output.slice(-2000),
    });
  }
}

async function installDependencies(cwd: string, ...specs: string[]) {
  if (readEnv(process.env, 'PLUGIN_INSTALLER') === 'pnpm') {
    // Never use package-manager configuration, hooks or scripts from the checkout.
    // Install next to the staging directory so the final rename stays on the same filesystem.
    const scratch = mkdtempSync(cwd + '-deps-');
    try {
      const match = specs[0] && NPM_SPEC.exec(specs[0]);
      const manifest =
        match && match[1]
          ? { dependencies: { [match[1]]: match[2] } }
          : (JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as {
              dependencies?: object;
              optionalDependencies?: object;
            });
      const { dependencies, optionalDependencies } = manifest;
      writeFileSync(
        join(scratch, 'package.json'),
        JSON.stringify({ private: true, dependencies, optionalDependencies }),
      );
      await command(
        'pnpm',
        [
          'install',
          '--prod',
          '--ignore-scripts',
          '--ignore-workspace',
          '--ignore-pnpmfile',
          '--node-linker=hoisted',
        ],
        scratch,
      );
      renameSync(join(scratch, 'node_modules'), join(cwd, 'node_modules'));
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
    return;
  }
  await command(
    'npm',
    ['install', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--', ...specs],
    cwd,
  );
}

/** Downloads if needed and returns the folder that holds the manifest. */
export async function fetchPlugin(
  paths: PluginPaths,
  source: PluginSource,
  location: string,
): Promise<string> {
  if (source === 'builtin') {
    if (!builtinIds(paths).includes(location)) throw invalid('Dieses Plugin ist nicht eingebaut.');
    return pluginDir(paths, source, location);
  }
  if (source === 'local-path') {
    return canonicalLocalPath(location, dirname(paths.downloadDir));
  }
  const git = source === 'git' ? GIT_SPEC.exec(location) : null;
  if (source === 'git' && !git) {
    throw invalid('Bitte als „https://…#<40-stellige Commit-ID>“ angeben.');
  }
  const target = pluginDir(paths, source, location);
  const folder = downloadFolder(paths, source, location);
  // Pinned sources never change, so an existing download is reused.
  if (existsSync(folder)) return target;

  const staging = `${folder}.part`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  try {
    if (git) {
      const [, url = '', commit = ''] = git;
      await command('git', ['clone', '--quiet', '--no-checkout', '--', url, '.'], staging);
      await command('git', ['checkout', '--quiet', '--detach', commit], staging);
      const file = join(staging, 'package.json');
      const pkg = existsSync(file)
        ? (JSON.parse(readFileSync(file, 'utf8')) as { dependencies?: object })
        : {};
      if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0)
        await installDependencies(staging);
    } else {
      await installDependencies(staging, location);
    }
    renameSync(staging, folder);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  return target;
}
