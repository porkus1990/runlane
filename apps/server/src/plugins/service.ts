/**
 * Installing and enabling plugins. A plugin is installed disabled; it is enabled only after the
 * user confirmed exactly the manifest version and permissions they were shown (PLAN 9.3).
 */
import { join } from 'node:path';
import { loadManifest, ManifestError, toolId, type LoadedManifest } from '@werkbank/plugin-sdk';
import type { Actor, Plugin, PluginManifest, ToolEffect } from '@werkbank/shared';
import { ROOT } from '../config.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import {
  builtinIds,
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
  tools: { id: string; effect: ToolEffect; approval_preview: string | null }[];
  permissions: string[];
  connections: PluginManifest['connections'];
  /** What will be executed or contacted, as written in the manifest. */
  server: { command: string; env: string[] } | { url: string } | null;
  card_kinds: PluginManifest['card_kinds'];
  ui: PluginManifest['ui'];
}

export interface PluginView {
  source: PluginSource;
  location: string | null;
  installed: boolean;
  enabled: boolean;
  /** `changed`: the manifest differs from the confirmed one and needs a new confirmation. */
  problem: { code: 'invalid' | 'changed'; message: string } | null;
  plugin_id: string;
  description: PluginDescription | null;
}

/** An enabled plugin whose manifest is still the confirmed one. */
export interface ActivePlugin {
  record: Plugin;
  manifest: PluginManifest;
  dir: string;
}

export function describe({ manifest, digest }: LoadedManifest): PluginDescription {
  const mcp = manifest.mcp;
  return {
    plugin_id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    digest,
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
  };
}

export function createPluginService(ctx: AppContext, builtinDir = join(ROOT, 'plugins')) {
  const paths: PluginPaths = { builtinDir, downloadDir: join(ctx.config.dataDir, 'plugins') };
  const audit = (actor: Actor, action: string, target: string, details = {}) =>
    ctx.repos.auditLog.create({ actor, action, target, details });

  const load = (dir: string, source: PluginSource): LoadedManifest => {
    try {
      return loadManifest(dir, { builtin: source === 'builtin' });
    } catch (error) {
      if (!(error instanceof ManifestError)) throw error;
      throw new AppError(422, 'plugins.invalid_manifest', 'Das Manifest ist ungültig.', {
        problems: error.problems,
      });
    }
  };

  const dirOf = (record: Plugin) =>
    pluginDir(paths, record.source, record.location ?? record.plugin_id);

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
      view.description = describe(loaded);
      if (loaded.manifest.id !== record.plugin_id) {
        view.problem = { code: 'invalid', message: 'Die Kennung im Manifest hat sich geändert.' };
      } else if (record.enabled && record.config['manifest_digest'] !== loaded.digest) {
        view.problem = {
          code: 'changed',
          message: 'Das Manifest wurde seit der Freigabe geändert.',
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
    const loaded = load(await fetchPlugin(paths, source, location), source);
    const id = loaded.manifest.id;
    if (source === 'builtin' && id !== location) {
      throw new AppError(422, 'plugins.invalid_manifest', 'Ordnername und Kennung passen nicht.');
    }
    if (source !== 'builtin' && builtinIds(paths).includes(id)) {
      throw new AppError(409, 'plugins.duplicate', 'Diese Kennung hat ein eingebautes Plugin.');
    }
    return loaded;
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
      return describe(await read(source, location));
    },

    async install(source: PluginSource, location: string, actor: Actor): Promise<PluginView> {
      const loaded = await read(source, location);
      const { id, version } = loaded.manifest;
      if (ctx.repos.plugins.findByPluginId(id)) {
        throw new AppError(409, 'plugins.duplicate', `Das Plugin ${id} ist schon installiert.`);
      }
      const record = ctx.repos.plugins.create({
        plugin_id: id,
        version,
        source,
        location: source === 'builtin' ? null : location,
      });
      audit(actor, 'plugin.installed', id, { version, source, location });
      return inspect(record);
    },

    /** `confirmed` is what the dialog showed. */
    enable(
      pluginId: string,
      confirmed: { digest: string; permissions: string[] },
      actor: Actor,
    ): PluginView {
      const record = find(pluginId);
      const loaded = load(dirOf(record), record.source);
      const { permissions, version, id } = loaded.manifest;
      const same =
        id === pluginId &&
        confirmed.digest === loaded.digest &&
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
        config: { ...record.config, manifest_digest: loaded.digest },
      })!;
      audit(actor, 'plugin.enabled', pluginId, {
        version,
        digest: loaded.digest,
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
