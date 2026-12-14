/**
 * Runs without a repository (PLAN 6.6): actions and research. Their agent gets no file or shell
 * tools, only the released MCP tools and, for research, reading the web.
 */
import type { ApprovalLevel, Card, Project } from '@werkbank/shared';

export const WEB_TOOLS = ['WebSearch', 'WebFetch'] as const;

export function approvalLevelOf(card: Card, project: Project): ApprovalLevel {
  return card.agent_config.approval_level ?? project.defaults.approval_level ?? 'external';
}

/**
 * Built-in tools of a run without a repository. Web tools do not pass the approval proxy, so the
 * level `every_step` (PLAN 7.4) gets none.
 */
export function builtinToolsFor(card: Card, project: Project): string[] {
  const web = card.kind === 'research' && approvalLevelOf(card, project) !== 'every_step';
  return web ? [...WEB_TOOLS] : [];
}
