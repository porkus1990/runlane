/**
 * What a run gets from the plugins (PLAN 6.6, 9.3): the configuration of its gateway with only the
 * released tools. It holds the resolved secrets, so it never leaves the server process
 * (`plugins/host.ts`).
 */
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GatewayConfig, Upstream } from '@runlane/mcp-gateway';
import { tokenMarker } from '@runlane/mcp-gateway/token';
import { PLACEHOLDER } from '@runlane/plugin-sdk';
import type { ApprovalLevel, PluginManifest, PublicConnection, SystemText } from '@runlane/shared';
import { GRAPH_CONNECTION_TYPE, renderSystemText } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { includesDocuments } from '../connections/google.ts';
import { workspaceTypes } from '../connections/workspace.ts';
import { revision } from '../flows/http.ts';
import { activeGrant, connectionTypes } from './grants.ts';
import { createPluginService, pluginWorkDir, type PluginService } from './service.ts';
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
  /** The same reasons with their code, for the run log. */
  skippedTexts: SystemText[];
}

class Unavailable extends Error {}

const liveGrants = new WeakMap<GatewayConfig, (tool: string) => boolean>();
const grantBindings = new WeakMap<GatewayConfig, Map<string, string>>();
export const toolStillGranted = (config: GatewayConfig, tool: string) =>
  liveGrants.get(config)?.(tool) ?? true;
export const toolGrantBinding = (config: GatewayConfig, tool: string) =>
  grantBindings.get(config)?.get(tool);

/** `<data>/plugins/<id>/work`, owner only: HOME and TMPDIR of the plugin server. */
function ensureWorkDir(dataDir: string, pluginId: string): string {
  const dir = pluginWorkDir(dataDir, pluginId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

export function createPluginRuntime(ctx: AppContext, service: PluginService) {
  /** Fills `${connection.<type>.<field>}` from the first connection of that type. */
  function resolve(
    value: string,
    manifest: PluginManifest,
    runId: string,
    secrets: Set<string>,
    google?: PublicConnection,
    grant?: () => boolean,
    released: (connectionId: string) => boolean = () => true,
    used?: Set<string>,
  ): string {
    return value.replace(PLACEHOLDER, (placeholder, path: string) => {
      const [, type = '', field = ''] = path.split('.');
      // A server-side connector is never an MCP plugin credential.
      if (
        [
          ...workspaceTypes,
          GRAPH_CONNECTION_TYPE,
          'github_app',
          'automation_webhook',
          'slack',
          'teams',
          'discord',
        ].includes(type)
      )
        throw new Unavailable('Dieser Zugang ist nur für Runlane freigegeben.');
      const needed = manifest.connections.find((c) => c.type === type)?.scopes ?? [];
      const connections = ctx.connections
        .list(type)
        .filter((c) => released(c.id))
        .filter(
          (c) =>
            type !== 'google' ||
            (!includesDocuments(c.scopes) && needed.every((scope) => c.scopes.includes(scope))),
        );
      const connection =
        (type === 'google' ? google : undefined) ??
        connections.find((c) => c.status === 'ok') ??
        connections[0];
      if (!connection && type === 'google')
        throw new Unavailable(
          'Google ist nicht verbunden oder es fehlen Rechte. Bitte unter Einstellungen verbinden.',
        );
      if (!connection) throw new Unavailable(`Es gibt keine Verbindung vom Typ „${type}“.`);
      used?.add(connection.id);
      // The token itself must not end up in the MCP config, which the agent can read: the gateway
      // gets a one-time ticket and fetches the token when it starts the plugin.
      if (type === 'google' && field === 'access_token') {
        const ticket = pluginTokens(ctx).issue(runId, connection.id, grant);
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
    google?: PublicConnection,
    grant?: () => boolean,
    released?: (connectionId: string) => boolean,
    used?: Set<string>,
  ): Upstream['server'] {
    const mcp = manifest.mcp!;
    const fill = (values: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(values).map(([k, v]) => [
          k,
          resolve(v, manifest, runId, secrets, google, grant, released, used),
        ]),
      );
    return 'url' in mcp
      ? { url: mcp.url, headers: fill(mcp.headers) }
      : { command: mcp.command, args: mcp.args, env: fill(mcp.env) };
  }

  return {
    forRun({ runId, cardId, tools, approvalLevel }: RunPluginRequest): RunPlugins {
      const plugins: Upstream[] = [];
      const skipped: string[] = [];
      const skippedTexts: SystemText[] = [];
      const skip = (text: SystemText) => {
        skippedTexts.push(text);
        skipped.push(renderSystemText('de', text));
      };
      const secrets = new Set<string>();
      const guards = new Map<string, () => boolean>();
      const bindings = new Map<string, string>();
      const allowed = new Set(tools);
      const projectId = cardId ? ctx.repos.cards.get(cardId)?.project_id : undefined;
      const release = () => activeGrant(ctx, projectId);
      for (const id of new Set(tools.map((tool) => tool.split('.')[0]!))) {
        const active = service.active(id);
        if (!active?.manifest.mcp) {
          skip({ code: 'log.plugin_unavailable', params: { id } });
          continue;
        }
        try {
          const scoped = Object.values(active.manifest.tools).some((tool) => tool.google_scopes);
          let requested = tools.filter((tool) => tool.startsWith(`${id}.`));
          const types = connectionTypes(active.manifest);
          const limited = types.size > 0 ? release() : null;
          const released = limited
            ? (connectionId: string) => limited.connections.includes(connectionId)
            : undefined;
          if (limited) {
            for (const tool of requested.filter((tool) => !limited.tools.includes(tool))) {
              allowed.delete(tool);
              skip({ code: 'log.plugin_not_released', params: { tool } });
            }
            requested = requested.filter((tool) => limited.tools.includes(tool));
            if (requested.length === 0) continue;
          }
          const permits = (tool: string, connection: PublicConnection) => {
            const scopes = active.manifest.tools[tool]?.google_scopes;
            return scopes?.some((scope) => connection.scopes.includes(scope)) ?? false;
          };
          const google = scoped
            ? ctx.connections
                .list('google')
                .find(
                  (connection) =>
                    connection.status === 'ok' &&
                    (released?.(connection.id) ?? true) &&
                    !includesDocuments(connection.scopes) &&
                    requested.some((tool) => permits(tool, connection)),
                )
            : undefined;
          if (scoped && !google)
            throw new Unavailable('Google-Zugriff fehlt. / Google access is missing.');
          let grant: (() => boolean) | undefined;
          if (google) {
            const stamp = revision(ctx, google.id);
            grant = () => {
              try {
                const current = service.active(id);
                return (
                  !!current &&
                  current.record.config['manifest_digest'] ===
                    active.record.config['manifest_digest'] &&
                  ctx.connections.get(google.id).status === 'ok' &&
                  revision(ctx, google.id) === stamp
                );
              } catch {
                return false;
              }
            };
            for (const tool of requested) {
              if (!permits(tool, google)) {
                allowed.delete(tool);
                skip({ code: 'log.plugin_google', params: { tool } });
                continue;
              }
              guards.set(tool, grant);
              bindings.set(tool, stamp);
            }
          }
          const used = new Set<string>(google ? [google.id] : []);
          const upstream = server(active.manifest, runId, secrets, google, grant, released, used);
          if (limited) {
            // A release the owner withdraws later also stops the tools of a running gateway.
            for (const tool of requested) {
              const earlier = guards.get(tool);
              guards.set(tool, () => {
                const now = release();
                const still =
                  !now ||
                  (now.tools.includes(tool) && [...used].every((c) => now.connections.includes(c)));
                return still && (earlier?.() ?? true);
              });
            }
          }
          plugins.push({
            id,
            dir: active.dir,
            builtin: active.record.source === 'builtin',
            work_dir: ensureWorkDir(ctx.config.dataDir, id),
            server: upstream,
            tools: active.manifest.tools,
          });
        } catch (error) {
          if (!(error instanceof Unavailable)) throw error;
          for (const tool of tools.filter((tool) => tool.startsWith(`${id}.`)))
            allowed.delete(tool);
          skip({ code: 'log.plugin_error', params: { id, message: error.message } });
        }
      }
      if (plugins.length === 0) return { config: null, secretive: false, skipped, skippedTexts };
      const config: GatewayConfig = {
        run_id: runId,
        card_id: cardId,
        approval_level: approvalLevel,
        tools: [...allowed],
        plugins,
        log_file: join(ctx.config.dataDir, 'logs', 'plugin-calls', `${runId}.jsonl`),
      };
      liveGrants.set(config, (tool) => guards.get(tool)?.() ?? true);
      grantBindings.set(config, bindings);
      return { config, secretive: secrets.size > 0, skipped, skippedTexts };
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
