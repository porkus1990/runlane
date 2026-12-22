/**
 * What a run gets from the plugins (PLAN 6.6, 9.3): the configuration of its gateway with only the
 * released tools. It holds the resolved secrets, so it never leaves the server process
 * (`plugins/host.ts`).
 */
import { join } from 'node:path';
import type { GatewayConfig, Upstream } from '@werkbank/mcp-gateway';
import { tokenMarker } from '@werkbank/mcp-gateway/token';
import { PLACEHOLDER } from '@werkbank/plugin-sdk';
import type { ApprovalLevel, PluginManifest } from '@werkbank/shared';
import type { AppContext } from '../context.ts';
import { includesDocuments } from '../connections/google.ts';
import { workspaceTypes } from '../connections/workspace.ts';
import { createPluginService, type PluginService } from './service.ts';
import { pluginTokens, tokenUrls } from './tokens.ts';

export interface RunPluginRequest {
  runId: string;
  cardId: string | null;
  /** `card.agent_config.tools`, e.g. `gmail.send`. */
  tools: string[];
  approvalLevel: ApprovalLevel;
}

export interface RunPlugins {
  /** For the gateway of the run; `null` if no plugin tool is released. */
  config: GatewayConfig | null;
  /** A plugin got a secret: the agent of such a run gets no shell. */
  secretive: boolean;
  /** Why a plugin of a released tool is missing, for the run log. */
  skipped: string[];
}

class Unavailable extends Error {}

export function createPluginRuntime(ctx: AppContext, service: PluginService) {
  /** Fills `${connection.<type>.<field>}` from the first connection of that type. */
  function resolve(
    value: string,
    manifest: PluginManifest,
    runId: string,
    secrets: Set<string>,
  ): string {
    return value.replace(PLACEHOLDER, (placeholder, path: string) => {
      const [, type = '', field = ''] = path.split('.');
      // A server-side connector is never an MCP plugin credential.
      if ([...workspaceTypes, 'github_app', 'automation_webhook', 'slack', 'teams'].includes(type))
        throw new Unavailable('Dieser Zugang ist nur für Runlane freigegeben.');
      const needed = manifest.connections.find((c) => c.type === type)?.scopes ?? [];
      const connections = ctx.connections
        .list(type)
        .filter(
          (c) =>
            type !== 'google' ||
            (!includesDocuments(c.scopes) && needed.every((scope) => c.scopes.includes(scope))),
        );
      const connection = connections.find((c) => c.status === 'ok') ?? connections[0];
      if (!connection && type === 'google')
        throw new Unavailable(
          'Google ist nicht verbunden oder es fehlen Rechte. Bitte unter Einstellungen verbinden.',
        );
      if (!connection) throw new Unavailable(`Es gibt keine Verbindung vom Typ „${type}“.`);
      // The token itself must not end up in the MCP config, which the agent can read: the gateway
      // gets a one-time ticket and fetches the token when it starts the plugin.
      if (type === 'google' && field === 'access_token') {
        const ticket = pluginTokens(ctx).issue(runId, connection.id);
        // A Google token counts as a secret like any other: such a run gets no shell (D-270).
        secrets.add(ticket);
        return tokenMarker(tokenUrls(ctx), ticket);
      }
      // The refresh token and client secret stay on the server.
      if (field === 'secret' && type !== 'google') {
        const secret = ctx.connections.getSecret(connection.id, {
          actor: `agent:${runId}`,
          purpose: 'plugin.run',
        });
        secrets.add(secret);
        return secret;
      }
      const config = connection.config[field];
      if (typeof config !== 'string') {
        throw new Unavailable(`Der Wert für ${placeholder} ist nicht verfügbar.`);
      }
      return config;
    });
  }

  function server(
    manifest: PluginManifest,
    runId: string,
    secrets: Set<string>,
  ): Upstream['server'] {
    const mcp = manifest.mcp!;
    const fill = (values: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(values).map(([k, v]) => [k, resolve(v, manifest, runId, secrets)]),
      );
    return 'url' in mcp
      ? { url: mcp.url, headers: fill(mcp.headers) }
      : { command: mcp.command, args: mcp.args, env: fill(mcp.env) };
  }

  return {
    forRun({ runId, cardId, tools, approvalLevel }: RunPluginRequest): RunPlugins {
      const plugins: Upstream[] = [];
      const skipped: string[] = [];
      const secrets = new Set<string>();
      for (const id of new Set(tools.map((tool) => tool.split('.')[0]!))) {
        const active = service.active(id);
        if (!active?.manifest.mcp) {
          skipped.push(`Plugin ${id} ist nicht installiert, nicht aktiv oder hat keine Werkzeuge.`);
          continue;
        }
        try {
          plugins.push({
            id,
            dir: active.dir,
            builtin: active.record.source === 'builtin',
            server: server(active.manifest, runId, secrets),
            tools: active.manifest.tools,
          });
        } catch (error) {
          if (!(error instanceof Unavailable)) throw error;
          skipped.push(`Plugin ${id}: ${error.message}`);
        }
      }
      if (plugins.length === 0) return { config: null, secretive: false, skipped };
      const config: GatewayConfig = {
        run_id: runId,
        card_id: cardId,
        approval_level: approvalLevel,
        tools,
        plugins,
        log_file: join(ctx.config.dataDir, 'logs', 'plugin-calls', `${runId}.jsonl`),
      };
      return { config, secretive: secrets.size > 0, skipped };
    },
  };
}

const services = new WeakMap<AppContext, PluginService>();

/** One service per app, like `runnerHub(app.ctx)`. */
export function pluginService(ctx: AppContext): PluginService {
  let service = services.get(ctx);
  if (!service) services.set(ctx, (service = createPluginService(ctx)));
  return service;
}

export const pluginRuntime = (ctx: AppContext) => createPluginRuntime(ctx, pluginService(ctx));
