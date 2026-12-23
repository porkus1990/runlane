/** Reading and checking `runlane.plugin.json` (PLAN 9.2/9.3); `werkbank.plugin.json` is the deprecated name. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import semver from 'semver';
import { z } from 'zod';
import { pluginManifestSchema, usesLegacyRangeField, type PluginManifest } from '@runlane/shared';

export const MANIFEST_FILE = 'runlane.plugin.json';
/** Deprecated manifest name of the Werkbank era; read when the new file is missing (HR-2). */
export const LEGACY_MANIFEST_FILE = 'werkbank.plugin.json';

/** File name a plugin folder uses: the new name wins; `undefined` if there is none. */
export function manifestFileIn(dir: string): string | undefined {
  if (existsSync(join(dir, MANIFEST_FILE))) return MANIFEST_FILE;
  if (existsSync(join(dir, LEGACY_MANIFEST_FILE))) return LEGACY_MANIFEST_FILE;
  return undefined;
}

/** Version of the plugin interface; the manifest field `runlane` is a range over it. */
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
/** Would reach into Runlane itself or change how the child process loads code. */
const FORBIDDEN_ENV = /^(WERKBANK_|RUNLANE_|GIT_|LD_|DYLD_|NODE_OPTIONS$|PATH$|HOME$)/;
export const PLACEHOLDER = /\$\{([^}]*)\}/g;

/** Full tool name as used on cards, e.g. `gmail.send`. */
export function toolId(pluginId: string, key: string): string {
  return key.startsWith(`${pluginId}.`) ? key : `${pluginId}.${key}`;
}

/** Problems the schema cannot express. */
function semanticProblems(manifest: PluginManifest, dir: string, builtin: boolean): string[] {
  const problems: string[] = [];
  const range = semver.validRange(manifest.runlane);
  if (!range) problems.push(`„runlane“ ist kein Versionsbereich: ${manifest.runlane}`);
  else if (!semver.satisfies(PLUGIN_API_VERSION, range)) {
    problems.push(
      `Das Plugin braucht Runlane ${manifest.runlane}, vorhanden ist ${PLUGIN_API_VERSION}.`,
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

  if (manifest.sync) {
    // Connectors run in the plugin server; the owner must see the capability as a permission.
    if (!manifest.permissions.includes('sync')) {
      problems.push('Sync-Konnektoren brauchen die Berechtigung „sync“ unter „permissions“.');
    }
    if (!manifest.mcp || !('command' in manifest.mcp)) {
      problems.push('Sync-Konnektoren brauchen einen MCP-Server mit „command“.');
    }
    const names = manifest.sync.connectors.map((c) => c.name);
    if (new Set(names).size !== names.length) problems.push('Konnektoren sind doppelt angegeben.');
    for (const connector of manifest.sync.connectors) {
      if (!connector.capabilities.includes('pull')) {
        problems.push(`Konnektor ${connector.name}: „pull“ ist Pflicht.`);
      }
      if (new Set(connector.capabilities).size !== connector.capabilities.length) {
        problems.push(`Konnektor ${connector.name}: Fähigkeiten sind doppelt angegeben.`);
      }
    }
  } else if (manifest.permissions.includes('sync')) {
    problems.push('Die Berechtigung „sync“ ohne Konnektoren unter „sync“.');
  }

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
  /** Deprecated spellings the manifest still uses (file name, range field); empty if none. */
  deprecations: string[];
}

export function loadManifest(dir: string, { builtin = false } = {}): LoadedManifest {
  let text: string;
  let json: unknown;
  const file = manifestFileIn(dir) ?? MANIFEST_FILE;
  try {
    text = readFileSync(join(dir, file), 'utf8');
    json = JSON.parse(text);
  } catch (error) {
    throw new ManifestError([`${file} nicht lesbar: ${(error as Error).message}`]);
  }
  const parsed = pluginManifestSchema.safeParse(json);
  if (!parsed.success) throw new ManifestError([z.prettifyError(parsed.error)]);
  const problems = semanticProblems(parsed.data, dir, builtin);
  if (problems.length > 0) throw new ManifestError(problems);
  const deprecations: string[] = [];
  if (file === LEGACY_MANIFEST_FILE) {
    deprecations.push(
      `${LEGACY_MANIFEST_FILE} ist veraltet. Bitte in ${MANIFEST_FILE} umbenennen.`,
    );
  }
  if (usesLegacyRangeField(json)) {
    deprecations.push('Das Manifestfeld „werkbank“ ist veraltet. Bitte „runlane“ verwenden.');
  }
  return {
    manifest: parsed.data,
    digest: createHash('sha256').update(text).digest('hex'),
    deprecations,
  };
}
