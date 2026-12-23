/**
 * Installing and enabling plugins. A plugin is installed disabled; it is enabled only after the
 * user confirmed exactly the manifest version and permissions they were shown (PLAN 9.3).
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { warnEnv } from '../env.ts';
import { loadManifest, ManifestError, toolId, type LoadedManifest } from '@runlane/plugin-sdk';
import type { Actor, Plugin, PluginManifest, ToolEffect } from '@runlane/shared';
import { ROOT } from '../config.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { IntegrityError, treeDigest } from './integrity.ts';
import { assertSourceAllowed, readSourcePolicy, sourceAllowed } from './source-policy.ts';
import {
  builtinIds,
  codeRoot,
  fetchPlugin,
  pluginDir,
  removeDownload,
  type PluginPaths,
  type PluginSource,
} from './sources.ts';

export interface PluginDescription {
  plugin_id: string;
  name: string;
  version: string;
  digest: string;
  /** Checksum of the plugin's code (folder tree); `null` for built-in plugins. */
  code_digest: string | null;
  /** The canonical folder of a local plugin, as it will be stored. */
  resolved_location: string | null;
  tools: { id: string; effect: ToolEffect; approval_preview: string | null }[];
  permissions: string[];
  connections: PluginManifest['connections'];
  /** What will be executed or contacted, as written in the manifest. */
  server: { command: string; env: string[] } | { url: string } | null;
  card_kinds: PluginManifest['card_kinds'];
  ui: PluginManifest['ui'];
  /** Sync connectors the plugin offers (capability `sync`); `null` if none. */
  sync: PluginManifest['sync'] | null;
}

export interface PluginView {
  source: PluginSource;
  location: string | null;
  installed: boolean;
  enabled: boolean;
  /**
   * `changed`: the manifest differs from the confirmed one; `code_changed`: the code of the folder
   * does not match the confirmed checksum; `blocked`: the owner's source list no longer allows it.
   * All three need the owner's action before the plugin starts again.
   */
  problem: { code: 'invalid' | 'changed' | 'code_changed' | 'blocked'; message: string } | null;
  plugin_id: string;
  description: PluginDescription | null;
}

/** An enabled plugin whose manifest is still the confirmed one. */
export interface ActivePlugin {
  record: Plugin;
  manifest: PluginManifest;
  dir: string;
}

export function describe(
  { manifest, digest }: LoadedManifest,
  extra: { code_digest?: string | null; resolved_location?: string | null } = {},
): PluginDescription {
  const mcp = manifest.mcp;
  return {
    plugin_id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    digest,
    code_digest: extra.code_digest ?? null,
    resolved_location: extra.resolved_location ?? null,
    tools: Object.entries(manifest.tools).map(([key, tool]) => ({
      id: toolId(manifest.id, key),
      effect: tool.effect,
      approval_preview: tool.approval_preview ?? null,
    })),
    permissions: manifest.permissions,
    connections: manifest.connections,
    server: !mcp
      ? null
      : 'url' in mcp
        ? { url: mcp.url }
        : { command: [mcp.command, ...mcp.args].join(' '), env: Object.keys(mcp.env) },
    card_kinds: manifest.card_kinds,
    ui: manifest.ui,
    sync: manifest.sync ?? null,
  };
}

/** Private home and temp folder of a plugin's server. */
export const pluginWorkDir = (dataDir: string, pluginId: string) =>
  join(dataDir, 'plugins', pluginId, 'work');

export function createPluginService(ctx: AppContext, builtinDir = join(ROOT, 'plugins')) {
  const paths: PluginPaths = { builtinDir, downloadDir: join(ctx.config.dataDir, 'plugins') };
  const audit = (actor: Actor, action: string, target: string, details = {}) =>
    ctx.repos.auditLog.create({ actor, action, target, details });

  const load = (dir: string, source: PluginSource): LoadedManifest => {
    try {
      const loaded = loadManifest(dir, { builtin: source === 'builtin' });
      for (const note of loaded.deprecations) warnEnv(`Plugin ${loaded.manifest.id}: ${note}`);
      return loaded;
    } catch (error) {
      if (!(error instanceof ManifestError)) throw error;
      throw new AppError(422, 'plugins.invalid_manifest', 'Das Manifest ist ungültig.', {
        problems: error.problems,
      });
    }
  };

  const dirOf = (record: Plugin) =>
    pluginDir(paths, record.source, record.location ?? record.plugin_id);

  /** Checksum of the code a plugin would run; built-in plugins ship with the server. */
  const codeDigestOf = (source: PluginSource, location: string | null, id: string) => {
    if (source === 'builtin') return null;
    try {
      return treeDigest(codeRoot(paths, source, location ?? id));
    } catch (error) {
      if (error instanceof IntegrityError) {
        throw new AppError(422, 'plugins.invalid_manifest', error.message);
      }
      throw error;
    }
  };

  /** Each detected change is audited once per checksum, not on every look. */
  const reported = new Set<string>();
  const noteChange = (record: Plugin, current: string | null) => {
    const key = `${record.plugin_id}:${current}`;
    if (reported.has(key)) return;
    reported.add(key);
    audit('system', 'plugin.changed', record.plugin_id, {
      source: record.source,
      expected: record.config['code_digest'] ?? null,
      found: current,
    });
  };

  const find = (pluginId: string): Plugin => {
    const record = ctx.repos.plugins.findByPluginId(pluginId);
    if (!record) throw notFound();
    return record;
  };

  /** Reads the manifest of an installed plugin and compares it with the confirmed one. */
  function inspect(record: Plugin): PluginView {
    const view: PluginView = {
      source: record.source,
      location: record.location,
      installed: true,
      enabled: record.enabled,
      problem: null,
      plugin_id: record.plugin_id,
      description: null,
    };
    try {
      const loaded = load(dirOf(record), record.source);
      const code = codeDigestOf(record.source, record.location, record.plugin_id);
      view.description = describe(loaded, {
        code_digest: code,
        resolved_location: record.source === 'local-path' ? record.location : null,
      });
      if (loaded.manifest.id !== record.plugin_id) {
        view.problem = { code: 'invalid', message: 'Die Kennung im Manifest hat sich geändert.' };
      } else if (record.enabled && record.config['manifest_digest'] !== loaded.digest) {
        view.problem = {
          code: 'changed',
          message: 'Das Manifest wurde seit der Freigabe geändert.',
        };
      } else if (record.enabled && code !== null && record.config['code_digest'] !== code) {
        // Fail closed: also a plugin enabled before checksums existed must be confirmed once.
        noteChange(record, code);
        view.problem = {
          code: 'code_changed',
          message: 'Der Code wurde seit der Freigabe geändert. Das Plugin startet nicht.',
        };
      } else if (
        record.enabled &&
        !sourceAllowed(readSourcePolicy(ctx), record.source, record.location ?? record.plugin_id)
      ) {
        view.problem = {
          code: 'blocked',
          message: 'Die Quelle ist in den erlaubten Plugin-Quellen nicht mehr freigegeben.',
        };
      }
    } catch (error) {
      const problems = (error as AppError).details as { problems?: string[] } | undefined;
      view.problem = {
        code: 'invalid',
        message: problems?.problems?.join(' ') ?? (error as Error).message,
      };
    }
    return view;
  }

  /** Built-in plugins that are not installed yet. */
  function available(installed: Set<string>): PluginView[] {
    return builtinIds(paths)
      .filter((id) => !installed.has(id))
      .map((id) => {
        const view: PluginView = {
          source: 'builtin',
          location: id,
          installed: false,
          enabled: false,
          problem: null,
          plugin_id: id,
          description: null,
        };
        try {
          view.description = describe(load(pluginDir(paths, 'builtin', id), 'builtin'));
        } catch (error) {
          view.problem = { code: 'invalid', message: (error as Error).message };
        }
        return view;
      });
  }

  async function read(source: PluginSource, location: string) {
    assertSourceAllowed(ctx, source, location);
    const dir = await fetchPlugin(paths, source, location);
    const loaded = load(dir, source);
    const id = loaded.manifest.id;
    if (source === 'builtin' && id !== location) {
      throw new AppError(422, 'plugins.invalid_manifest', 'Ordnername und Kennung passen nicht.');
    }
    if (source !== 'builtin' && builtinIds(paths).includes(id)) {
      throw new AppError(409, 'plugins.duplicate', 'Diese Kennung hat ein eingebautes Plugin.');
    }
    // A local folder is stored in its canonical form: what was shown is what runs.
    const stored = source === 'local-path' ? dir : location;
    return { loaded, stored, code: codeDigestOf(source, stored, id) };
  }

  return {
    list(): PluginView[] {
      const records = ctx.repos.plugins.list();
      return [
        ...records.map(inspect),
        ...available(new Set(records.map((record) => record.plugin_id))),
      ].sort((a, b) => a.plugin_id.localeCompare(b.plugin_id));
    },

    /** Downloads if needed and shows what an installation would bring; installs nothing. */
    async preview(source: PluginSource, location: string): Promise<PluginDescription> {
      const { loaded, stored, code } = await read(source, location);
      return describe(loaded, {
        code_digest: code,
        resolved_location: source === 'local-path' ? stored : null,
      });
    },

    async install(source: PluginSource, location: string, actor: Actor): Promise<PluginView> {
      const { loaded, stored, code } = await read(source, location);
      const { id, version } = loaded.manifest;
      if (ctx.repos.plugins.findByPluginId(id)) {
        throw new AppError(409, 'plugins.duplicate', `Das Plugin ${id} ist schon installiert.`);
      }
      const record = ctx.repos.plugins.create({
        plugin_id: id,
        version,
        source,
        location: source === 'builtin' ? null : stored,
        config: code ? { code_digest: code } : {},
      });
      audit(actor, 'plugin.installed', id, { version, source, location: stored, digest: code });
      return inspect(record);
    },

    /** `confirmed` is what the dialog showed. */
    enable(
      pluginId: string,
      confirmed: { digest: string; permissions: string[]; code_digest?: string | undefined },
      actor: Actor,
    ): PluginView {
      const record = find(pluginId);
      const loaded = load(dirOf(record), record.source);
      const { permissions, version, id } = loaded.manifest;
      const code = codeDigestOf(record.source, record.location, record.plugin_id);
      const same =
        id === pluginId &&
        confirmed.digest === loaded.digest &&
        (confirmed.code_digest === undefined || confirmed.code_digest === code) &&
        [...confirmed.permissions].sort().join('\n') === [...permissions].sort().join('\n');
      if (!same) {
        throw new AppError(
          409,
          'plugins.confirmation_outdated',
          'Das Plugin hat sich geändert. Bitte die Angaben neu prüfen.',
        );
      }
      const updated = ctx.repos.plugins.update(record.id, {
        enabled: true,
        version,
        granted_permissions: permissions,
        config: {
          ...record.config,
          manifest_digest: loaded.digest,
          ...(code ? { code_digest: code } : {}),
        },
      })!;
      audit(actor, 'plugin.enabled', pluginId, {
        version,
        digest: loaded.digest,
        code_digest: code,
        permissions,
        tools: describe(loaded).tools.map((t) => `${t.id}:${t.effect}`),
      });
      return inspect(updated);
    },

    disable(pluginId: string, actor: Actor): PluginView {
      const record = find(pluginId);
      const updated = ctx.repos.plugins.update(record.id, { enabled: false })!;
      audit(actor, 'plugin.disabled', pluginId);
      return inspect(updated);
    },

    remove(pluginId: string, actor: Actor): void {
      const record = find(pluginId);
      ctx.repos.plugins.delete(record.id);
      removeDownload(paths, record.source, record.location ?? record.plugin_id);
      rmSync(pluginWorkDir(ctx.config.dataDir, pluginId), { recursive: true, force: true });
      audit(actor, 'plugin.removed', pluginId);
    },

    active(pluginId: string): ActivePlugin | null {
      const record = ctx.repos.plugins.findByPluginId(pluginId);
      if (!record?.enabled) return null;
      const view = inspect(record);
      if (view.problem) return null;
      const dir = dirOf(record);
      return { record, manifest: load(dir, record.source).manifest, dir };
    },
  };
}

export type PluginService = ReturnType<typeof createPluginService>;
