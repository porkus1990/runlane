/** Reading and checking `werkbank.plugin.json` (PLAN 9.2/9.3). */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import semver from 'semver';
import { z } from 'zod';
import { pluginManifestSchema, type PluginManifest } from '@werkbank/shared';

export const MANIFEST_FILE = 'werkbank.plugin.json';

/** Version of the plugin interface; the manifest field `werkbank` is a range over it. */
export const PLUGIN_API_VERSION = '1.0.0';

export class ManifestError extends Error {
  problems: string[];

  constructor(problems: string[]) {
    super(problems.join(' '));
    this.problems = problems;
  }
}

const TOOL_KEY = /^[A-Za-z0-9_.-]+$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
/** Would reach into the Werkbank itself or change how the child process loads code. */
const FORBIDDEN_ENV = /^(WERKBANK_|GIT_|LD_|DYLD_|NODE_OPTIONS$|PATH$|HOME$)/;
export const PLACEHOLDER = /\$\{([^}]*)\}/g;

/** Full tool name as used on cards, e.g. `gmail.send`. */
export function toolId(pluginId: string, key: string): string {
  return key.startsWith(`${pluginId}.`) ? key : `${pluginId}.${key}`;
}

/** Problems the schema cannot express. */
function semanticProblems(manifest: PluginManifest, dir: string, builtin: boolean): string[] {
  const problems: string[] = [];
  const range = semver.validRange(manifest.werkbank);
  if (!range) problems.push(`„werkbank“ ist kein Versionsbereich: ${manifest.werkbank}`);
  else if (!semver.satisfies(PLUGIN_API_VERSION, range)) {
    problems.push(
      `Das Plugin braucht Werkbank ${manifest.werkbank}, vorhanden ist ${PLUGIN_API_VERSION}.`,
    );
  }
  if (manifest.trusted && !builtin) problems.push('Nur eingebaute Plugins dürfen „trusted“ sein.');

  const keys = Object.keys(manifest.tools);
  const ids = new Set(keys.map((key) => toolId(manifest.id, key)));
  for (const key of keys) {
    if (!TOOL_KEY.test(key)) problems.push(`Ungültiger Werkzeugname: ${key}`);
  }
  if (ids.size !== keys.length) problems.push('Werkzeuge sind doppelt angegeben.');
  if (keys.length > 0 && !manifest.mcp) problems.push('Werkzeuge ohne MCP-Server („mcp“ fehlt).');

  const declared = new Set(manifest.connections.map((c) => c.type));
  const values =
    manifest.mcp && 'command' in manifest.mcp ? manifest.mcp.env : (manifest.mcp?.headers ?? {});
  for (const [name, value] of Object.entries(values)) {
    if (manifest.mcp && 'command' in manifest.mcp) {
      if (!ENV_NAME.test(name) || FORBIDDEN_ENV.test(name)) {
        problems.push(`Umgebungsvariable nicht erlaubt: ${name}`);
      }
    }
    for (const match of value.matchAll(PLACEHOLDER)) {
      const [scope, type, field, ...rest] = match[1]!.split('.');
      if (scope !== 'connection' || !type || !field || rest.length > 0) {
        problems.push(`Unbekannter Platzhalter: ${match[0]}`);
      } else if (!declared.has(type)) {
        problems.push(`Platzhalter ${match[0]} ohne Eintrag unter „connections“.`);
      }
    }
  }

  for (const { entry } of manifest.ui) {
    const file = join(dir, entry);
    // The real path also catches symlinks that point outside of the plugin.
    if (!existsSync(file) || !realpathSync(file).startsWith(realpathSync(dir) + sep)) {
      problems.push(`Oberflächen-Datei fehlt oder liegt außerhalb des Plugins: ${entry}`);
    }
  }
  return problems;
}

export interface LoadedManifest {
  manifest: PluginManifest;
  /** SHA-256 of the file; the user confirms exactly this version of the manifest. */
  digest: string;
}

export function loadManifest(dir: string, { builtin = false } = {}): LoadedManifest {
  let text: string;
  let json: unknown;
  try {
    text = readFileSync(join(dir, MANIFEST_FILE), 'utf8');
    json = JSON.parse(text);
  } catch (error) {
    throw new ManifestError([`${MANIFEST_FILE} nicht lesbar: ${(error as Error).message}`]);
  }
  const parsed = pluginManifestSchema.safeParse(json);
  if (!parsed.success) throw new ManifestError([z.prettifyError(parsed.error)]);
  const problems = semanticProblems(parsed.data, dir, builtin);
  if (problems.length > 0) throw new ManifestError(problems);
  return { manifest: parsed.data, digest: createHash('sha256').update(text).digest('hex') };
}
