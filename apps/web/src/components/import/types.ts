/** Local copy of the server's import shapes (docs/handoff/4.2.md). */
export interface ImportRepo {
  key: string;
  provider: 'github' | 'local';
  owner: string;
  name: string;
  description: string;
  language: string | null;
  default_branch: string;
  connection_id: string | null;
  local_path: string | null;
  runner_id: string | null;
}

/** A repository offered by a source. */
export interface Candidate {
  repo: ImportRepo;
  pushed_at: string | null;
  archived?: boolean;
  /** Name of the project that already has it. */
  imported: string | null;
}

export interface ImportGroup {
  id: string;
  name: string;
  slug: string;
  repo_keys: string[];
  project_id: string | null;
}

export interface ImportTask {
  id: string;
  kind: 'analysis' | 'grouping';
  repo_key: string | null;
  status: 'queued' | 'running' | 'done' | 'failed';
  error: string | null;
  cost_usd: number;
}

export interface PreviewCard {
  key: string;
  title: string;
  kind: string;
  priority: string;
  source: string;
}

export interface GroupPreview {
  group_id: string;
  summary: string;
  stack: string[];
  test_command: string | null;
  setup_command: string | null;
  rules: string;
  warnings: string[];
  columns: { name: string; role: string }[];
  cards: PreviewCard[];
  known_cards: number;
}

export interface Import {
  id: string;
  repos: ImportRepo[];
  groups: ImportGroup[];
  tasks: ImportTask[];
  applied: Record<string, string>;
  previews: GroupPreview[];
  waiting_for_runner: boolean;
}

export interface ImportSummary {
  id: string;
  created_at: string;
  names: string[];
  done: boolean;
}

export const repoLabel = (repo: ImportRepo) =>
  repo.provider === 'github' ? `${repo.owner}/${repo.name}` : (repo.local_path ?? repo.name);
