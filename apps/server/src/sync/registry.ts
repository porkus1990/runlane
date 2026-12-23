/**
 * Registry of sync connectors (SY-9): built-in connectors and connectors that plugins offer (capability `sync`),
 * listed together. Built-in ones register themselves (SY-6, SY-7); plugin connectors come from the enabled plugins
 * whose manifest is still the one the owner confirmed. A plugin without `sync` in its manifest never shows up here,
 * so it never receives a connector call.
 */
import { mkdirSync } from 'node:fs';
import type { Upstream } from '@runlane/mcp-gateway';
import type { ConnectorCapability, Connector, ConnectorFactory } from '@runlane/sync-sdk';
import { SyncError } from '@runlane/sync-sdk';
import type { AppContext } from '../context.ts';
import { pluginService } from '../plugins/runtime.ts';
import { pluginWorkDir, type PluginService } from '../plugins/service.ts';
import { PLACEHOLDER } from '@runlane/plugin-sdk';
import { registerBuiltinConnectors } from './builtin-connectors.ts';
import { createPluginBridge, type BridgeDeps, type PluginBridge } from './plugin-bridge.ts';
import { createPluginConnector } from './plugin-connector.ts';

export interface RegisteredConnector {
  /** Unique key: `name` for built-in connectors, `<plugin id>.<name>` for plugin connectors. */
  key: string;
  origin: 'builtin' | 'plugin';
  /** Plugin that provides it; `null` for built-in connectors. */
  pluginId: string | null;
  name: string;
  version: string;
  capabilities: ConnectorCapability[];
  /** Display name and JSON Schema of the configuration (for the API and its forms). */
  title: string;
  configJsonSchema: Record<string, unknown>;
  /**
   * Checks a configuration without creating a connector. Built-in connectors use their schema; a plugin connector's
   * schema lives in the plugin process, so there only the shape is checked here and the plugin itself rejects a
   * configuration it does not accept (`invalid_config`) when the connector is created.
   */
  validateConfig(
    config: unknown,
  ):
    | { ok: true; config: Record<string, unknown> }
    | { ok: false; issues: { path: string; message: string }[] };
  /** A connector bound to the configuration; throws `SyncError('invalid_config')` if it does not fit. */
  create(config: unknown, options?: { timeoutMs?: number }): Promise<Connector>;
}

export interface SyncRegistryDeps {
  ctx: Pick<AppContext, 'config' | 'repos'>;
  plugins: Pick<PluginService, 'list' | 'active'>;
  bridge?: PluginBridge;
}

export function createSyncRegistry({
  ctx,
  plugins,
  bridge = createPluginBridge(),
}: SyncRegistryDeps) {
  const builtins = new Map<string, RegisteredConnector>();

  /** Environment of the plugin process for sync calls: manifest values without secrets (credentials come per call). */
  function upstreamFor(pluginId: string): { upstream: Upstream; permissions: string[] } | null {
    const active = plugins.active(pluginId);
    const mcp = active?.manifest.mcp;
    if (!active || !mcp || !('command' in mcp)) return null;
    const workDir = pluginWorkDir(ctx.config.dataDir, pluginId);
    mkdirSync(workDir, { recursive: true, mode: 0o700 });
    // Values with `${connection...}` placeholders are secrets of the agent path; a sync call never gets them.
    const env = Object.fromEntries(
      Object.entries(mcp.env).filter(([, value]) => !new RegExp(PLACEHOLDER.source).test(value)),
    );
    return {
      permissions: active.manifest.permissions,
      upstream: {
        id: pluginId,
        dir: active.dir,
        builtin: active.record.source === 'builtin',
        work_dir: workDir,
        server: { command: mcp.command, args: mcp.args, env },
        tools: {},
      },
    };
  }

  return {
    /**
     * Registers a built-in connector. The description is read from a connector made with `config` (default `{}`),
     * so the factory must accept that configuration.
     */
    registerBuiltin(factory: ConnectorFactory, config: unknown = {}): RegisteredConnector {
      const description = factory.create(config).describe();
      if (builtins.has(description.name))
        throw new Error(`Connector ${description.name} is already registered.`);
      const entry: RegisteredConnector = {
        key: description.name,
        origin: 'builtin',
        pluginId: null,
        name: description.name,
        version: description.version,
        capabilities: description.capabilities,
        title: description.title,
        configJsonSchema: description.configJsonSchema,
        validateConfig: (cfg) => {
          const parsed = factory.configSchema.safeParse(cfg);
          if (parsed.success)
            return { ok: true, config: (parsed.data ?? {}) as Record<string, unknown> };
          return {
            ok: false,
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          };
        },
        create: (cfg) => Promise.resolve(factory.create(cfg)),
      };
      builtins.set(entry.key, entry);
      return entry;
    },

    unregisterBuiltin(key: string): void {
      builtins.delete(key);
    },

    /** Built-in connectors first, then those of enabled, unchanged plugins, each group sorted by key. */
    list(): RegisteredConnector[] {
      const fromPlugins: RegisteredConnector[] = [];
      for (const view of plugins.list()) {
        const declared = view.description?.sync?.connectors;
        if (!view.enabled || view.problem || !declared) continue;
        for (const connector of declared) {
          const key = `${view.plugin_id}.${connector.name}`;
          fromPlugins.push({
            key,
            origin: 'plugin',
            pluginId: view.plugin_id,
            name: connector.name,
            version: connector.version,
            capabilities: [...connector.capabilities],
            title: connector.name,
            configJsonSchema: {},
            validateConfig: (cfg) =>
              cfg !== null && typeof cfg === 'object' && !Array.isArray(cfg)
                ? { ok: true, config: cfg as Record<string, unknown> }
                : {
                    ok: false,
                    issues: [{ path: '', message: 'Configuration must be an object.' }],
                  },
            create: async (config, options = {}) => {
              // Looked up again at use: a plugin changed or disabled meanwhile is not called.
              const target = upstreamFor(view.plugin_id);
              const now = plugins
                .active(view.plugin_id)
                ?.manifest.sync?.connectors.find((c) => c.name === connector.name);
              if (!target || !now)
                throw new SyncError('permanent', 'The plugin connector is not available.');
              return createPluginConnector({
                bridge,
                upstream: target.upstream,
                permissions: target.permissions,
                declared: now,
                config,
                ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
              });
            },
          });
        }
      }
      const sort = (a: RegisteredConnector, b: RegisteredConnector) => a.key.localeCompare(b.key);
      return [...[...builtins.values()].sort(sort), ...fromPlugins.sort(sort)];
    },

    get(key: string): RegisteredConnector | undefined {
      return this.list().find((entry) => entry.key === key);
    },
  };
}

export type SyncRegistry = ReturnType<typeof createSyncRegistry>;

const registries = new WeakMap<AppContext, SyncRegistry>();
/** One registry per app, like `pluginService(app.ctx)`. */
export function syncRegistry(ctx: AppContext, deps: { bridge?: BridgeDeps } = {}): SyncRegistry {
  let registry = registries.get(ctx);
  if (!registry) {
    registry = createSyncRegistry({
      ctx,
      plugins: pluginService(ctx),
      bridge: createPluginBridge(deps.bridge),
    });
    registries.set(ctx, registry);
    registerBuiltinConnectors(registry, ctx);
  }
  return registry;
}
