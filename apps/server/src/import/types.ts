/**
 * Shapes of the project import (PLAN 10.1). The web app has its own copy until they move to
 * `packages/shared` (docs/handoff/4.2.md).
 */
import type { ColumnRole, ImportProposal } from '@werkbank/shared';

export interface ImportRepo {
  /** `github:owner/name` or `local:<runner>:<path>`, lower case for GitHub. */
  key: string;
  provider: 'github' | 'local';
  owner: string;
  name: string;
  description: string;
  language: string | null;
  default_branch: string;
  connection_id: string | null;
  /** Folder on the runner `runner_id` (import of local folders). */
  local_path: string | null;
  runner_id: string | null;
}

export interface ImportGroup {
  id: string;
  name: string;
  slug: string;
  repo_keys: string[];
  /** Set if a repository already belongs to a project: only new cards are added there. */
  project_id: string | null;
}

export type TaskStatus = 'queued' | 'running' | 'done' | 'failed';

/** One read-only agent run of an import: analyses a repository or suggests the grouping. */
export interface ImportTask {
  id: string;
  kind: 'analysis' | 'grouping';
  repo_key: string | null;
  status: TaskStatus;
  runner_id: string | null;
  executor: string;
  model: string | null;
  prompt: string;
  attempts: number;
  error: string | null;
  cost_usd: number;
  started_at: string | null;
  warnings: string[];
  /** Numbers of the open issues the agent was told about. */
  issues: { number: number; url: string }[];
  proposal: ImportProposal | null;
}

export interface ImportState {
  repos: ImportRepo[];
  groups: ImportGroup[];
  tasks: ImportTask[];
  /** Group id → slug of the project it was applied to. */
  applied: Record<string, string>;
}

export interface PreviewCard {
  /** Stable key; also `external_ref.id` of the created card. */
  key: string;
  title: string;
  body: string;
  kind: 'code' | 'research' | 'action';
  priority: 'hoch' | 'mittel' | 'niedrig';
  labels: string[];
  source: string;
  evidence: string;
  repo_key: string;
  issue: { number: number; url: string } | null;
}

export interface GroupPreview {
  group_id: string;
  summary: string;
  stack: string[];
  test_command: string | null;
  setup_command: string | null;
  rules: string;
  warnings: string[];
  columns: { name: string; role: ColumnRole }[];
  /** Only cards the project does not have yet. */
  cards: PreviewCard[];
  known_cards: number;
}
