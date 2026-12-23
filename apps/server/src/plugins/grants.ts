/**
 * Plugin release per project. A plugin that uses a connection acts with the owner's access, so in a
 * project with other members such a tool works only after the owner released both the tool and the
 * connection (`defaults.plugin_grant`). An installation where only the owner works in the project is
 * not affected. Checked when a card is saved and again when a run is assigned.
 */
import { PLACEHOLDER } from '@runlane/plugin-sdk';
import type { PluginGrant, PluginManifest, Project } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';

/** Connection types a plugin draws on: declared, named in a placeholder or needed by a tool. */
export function connectionTypes(manifest: PluginManifest): Set<string> {
  const types = new Set(manifest.connections.map((c) => c.type));
  const mcp = manifest.mcp;
  if (mcp) {
    const values = Object.values('url' in mcp ? mcp.headers : mcp.env);
    for (const value of values) {
      for (const match of value.matchAll(PLACEHOLDER)) {
        const type = match[1]?.split('.')[1];
        if (type) types.add(type);
      }
    }
  }
  if (Object.values(manifest.tools).some((tool) => tool.google_scopes)) types.add('google');
  return types;
}

const NOTHING: PluginGrant = { tools: [], connections: [] };

/** The release in force, `null` if the project is not shared and nothing is restricted. */
export function activeGrant(ctx: AppContext, projectId: string | undefined): PluginGrant | null {
  if (!ctx.repos.access.sharedProject(projectId)) return null;
  // Without a known project nothing can have been released.
  return (projectId && ctx.repos.projects.get(projectId)?.defaults.plugin_grant) || NOTHING;
}

/**
 * The tools among `next` that are newly added and not released. A plugin that is not active
 * (`manifestOf` returns `null`) has no tools that could run; the check at assignment covers it
 * once it is enabled.
 */
export function unreleasedTools(
  ctx: AppContext,
  project: Project,
  before: readonly string[] | undefined,
  next: readonly string[] | undefined,
  manifestOf: (pluginId: string) => PluginManifest | null,
): string[] {
  const added = (next ?? []).filter((tool) => !(before ?? []).includes(tool));
  if (added.length === 0) return [];
  const grant = activeGrant(ctx, project.id);
  if (!grant) return [];
  const released = new Set(
    grant.connections.flatMap((id) => {
      const row = ctx.repos.connections.get(id);
      return row ? [row.type] : [];
    }),
  );
  return added.filter((tool) => {
    const manifest = manifestOf(tool.split('.')[0]!);
    if (!manifest) return false;
    const types = [...connectionTypes(manifest)];
    if (types.length === 0) return false;
    return !grant.tools.includes(tool) || types.some((type) => !released.has(type));
  });
}

export function assertToolsReleased(...args: Parameters<typeof unreleasedTools>): void {
  const tools = unreleasedTools(...args);
  if (tools.length === 0) return;
  throw new AppError(
    403,
    'plugins.not_released',
    `Diese Plugin-Werkzeuge sind für dieses Projekt nicht freigegeben: ${tools.join(', ')}. Der Besitzer muss Werkzeug und Verbindung freigeben.`,
    { tools },
  );
}
