/** Effect and approval of a tool call (PLAN 7.4, 9.2). */
import type { ApprovalLevel, ToolEffect } from '@werkbank/shared';

export interface ToolInfo {
  /** `<plugin>.<tool>`, as written on cards. */
  id: string;
  /** Unknown tools count as `external`. */
  effect: ToolEffect;
  known: boolean;
  approvalPreview: string | null;
  approvalRequired?: true | undefined;
}

/** Matches the name the plugin's server uses against the manifest, with or without prefix. */
export function describeTool(
  pluginId: string,
  tools: Record<
    string,
    {
      effect: ToolEffect;
      approval_preview?: string | undefined;
      approval_required?: true | undefined;
    }
  >,
  name: string,
): ToolInfo {
  const id = name.startsWith(`${pluginId}.`) ? name : `${pluginId}.${name}`;
  const key = [name, id].find((candidate) => Object.hasOwn(tools, candidate));
  const entry = key === undefined ? undefined : tools[key];
  return {
    id,
    effect: entry?.effect ?? 'external',
    known: entry !== undefined,
    approvalPreview: entry?.approval_preview ?? null,
    ...(entry?.approval_required && { approvalRequired: true }),
  };
}

/** A tool nobody declared needs an approval even at level `none`. */
export function needsApproval(level: ApprovalLevel, tool: ToolInfo): boolean {
  if (!tool.known || tool.approvalRequired || level === 'every_step') return true;
  // Before the plan is approved nothing may change; the server lets the rest pass afterwards.
  if (level === 'plan') return tool.effect !== 'read';
  return level !== 'none' && tool.effect === 'external';
}

/**
 * Name shown to the agent. Model APIs allow only `A-Za-z0-9_-`; Claude Code replaces other
 * characters with `_` (https://code.claude.com/docs/en/mcp), so the gateway does it itself.
 */
export const exposedName = (id: string): string => id.replace(/[^A-Za-z0-9_-]/g, '_');
