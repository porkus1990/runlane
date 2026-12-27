/** Shapes and queries of the sync API (docs/api/sync.md). */
import { queryOptions } from '@tanstack/react-query';
import type {
  SyncBoardState,
  SyncConflictRule,
  SyncDirection,
  SyncMapping,
  SyncNewBoardBehavior,
  SyncStatus,
} from '@runlane/shared';
import { api } from '../lib/api.ts';

export interface Connector {
  name: string;
  version: string;
  title: string;
  capabilities: string[];
  config_schema: Record<string, unknown>;
  /** Added in SY-10a; an older server leaves it out. */
  profiles?: string[];
}

export interface Source {
  id: string;
  connector: string;
  name: string;
  config: Record<string, unknown>;
  connection_id: string | null;
  schedule: string | null;
  new_boards: SyncNewBoardBehavior;
  status: SyncStatus;
  last_run_at: string | null;
  next_run_at: string | null;
  last_error_code: string | null;
}

export interface SourceBoard {
  id: string;
  external_board_id: string;
  name: string;
  state: SyncBoardState;
  last_seen_at: string;
  links: { id: string; project_id: string }[];
}

export interface ProjectLink {
  id: string;
  project_id: string;
  source: { id: string; name: string; connector: string };
  board: { id: string; external_board_id: string; name: string };
  direction: SyncDirection;
  mapping: SyncMapping;
  conflict_rule: SyncConflictRule;
  status: SyncStatus;
  last_run_at: string | null;
  next_run_at: string | null;
  last_error_code: string | null;
  open_conflicts: number;
  unreported_cards?: number;
}

export interface PreviewChange {
  kind: 'create' | 'update' | 'archive' | 'conflict' | 'push';
  external_id: string;
  title: string;
  fields: string[];
}

export interface Preview {
  changes: PreviewChange[];
  total: number;
  truncated: boolean;
}

export interface LinkRequest {
  board_id: string;
  project_id?: string;
  create?: { name: string };
  profile?: string;
  /** Left out while the person did not choose: the server picks what the source can do. */
  direction?: SyncDirection;
  conflict_rule: SyncConflictRule;
}

export interface LinkResult {
  link: ProjectLink;
  project: { id: string; slug: string; created: boolean };
}

export const connectorsQuery = queryOptions({
  queryKey: ['sync', 'connectors'],
  queryFn: () => api<{ connectors: Connector[] }>('/sync/connectors').then((r) => r.connectors),
});

export const sourcesQuery = queryOptions({
  queryKey: ['sync', 'sources'],
  queryFn: () => api<{ sources: Source[] }>('/sync/sources').then((r) => r.sources),
});

/** Boards are listed in pages of 200; sources with more are rare, the UI reads the first page. */
export const sourceBoardsQuery = (sourceId: string) =>
  queryOptions({
    queryKey: ['sync', 'boards', sourceId],
    queryFn: () =>
      api<{ boards: SourceBoard[]; next_cursor: string | null }>(
        `/sync/sources/${encodeURIComponent(sourceId)}/boards?limit=200`,
      ),
  });

export const projectLinksQuery = (project: string) =>
  queryOptions({
    queryKey: ['sync', 'links', project],
    queryFn: () =>
      api<{ links: ProjectLink[] }>(`/projects/${encodeURIComponent(project)}/sync-links`).then(
        (r) => r.links,
      ),
  });

/** Slug of a link-path segment is the project id; the server accepts id or slug. */
export const linkPath = (project: string, link: string) =>
  `/projects/${encodeURIComponent(project)}/sync-links/${encodeURIComponent(link)}`;

export interface SyncRun {
  id: string;
  link_id: string | null;
  kind: 'pull' | 'push' | 'discover';
  status: 'running' | 'succeeded' | 'failed';
  started_at: string;
  finished_at: string | null;
  counts: Record<string, number>;
  error_code: string | null;
}

export interface SyncConflict {
  id: string;
  created_at: string;
  link_id: string;
  item_id: string;
  card_id: string | null;
  external_id: string;
  field: string;
  state: 'open' | 'resolved';
}

export interface ConflictValues {
  field: string;
  local: string | null;
  external: string | null;
  external_error: 'unreadable' | 'missing' | null;
}

export interface SyncHint {
  id: string;
  /** `title`, `text`, `status`, `priority`, `labels`, `type`, `deleted` or `custom:<key>`. */
  field: string;
  local: string | null;
  external: string | null;
  external_error: 'unreadable' | 'missing' | null;
  /** Opaque mark of the two values shown; the server refuses a decision if either changed since. */
  seen: string;
  /** The card value was changed in Runlane too. */
  local_changed: boolean;
}

export interface SyncUnsent {
  field: string;
  reason: string;
  url: string | null;
}

export interface CardHints {
  hints: SyncHint[];
  unsent: SyncUnsent[];
  source: { id: string; name: string } | null;
}

export type HintChoice = 'external' | 'local';

const hintsPath = (project: string, card: string) =>
  `/projects/${encodeURIComponent(project)}/sync-hints/${encodeURIComponent(card)}`;

export const hintResolvePath = (project: string, card: string) =>
  `${hintsPath(project, card)}/resolve`;

export const cardHintsQuery = (project: string, card: string) =>
  queryOptions({
    queryKey: ['sync', 'hints', project, card],
    queryFn: () => api<CardHints>(hintsPath(project, card)),
    staleTime: 0,
    retry: false,
  });

export interface HintOverview {
  card_id: string;
  hints: number;
  unsent: number;
}

export const hintOverviewQuery = (project: string) =>
  queryOptions({
    queryKey: ['sync', 'hint-overview', project],
    queryFn: () =>
      api<{ cards: HintOverview[] }>(`/projects/${encodeURIComponent(project)}/sync-hints`),
  });

export const RUNS_SHOWN = 5;

export const linkRunsQuery = (project: string, link: string) =>
  queryOptions({
    queryKey: ['sync', 'runs', project, link],
    queryFn: () =>
      api<{ runs: SyncRun[] }>(`${linkPath(project, link)}/runs?limit=${RUNS_SHOWN}`).then(
        (r) => r.runs,
      ),
  });

export const projectConflictsQuery = (project: string, enabled = true) =>
  queryOptions({
    queryKey: ['sync', 'conflicts', project],
    queryFn: () =>
      api<{ conflicts: SyncConflict[] }>(
        `/projects/${encodeURIComponent(project)}/sync-conflicts?limit=200`,
      ).then((r) => r.conflicts),
    enabled,
  });

export const conflictValuesPath = (project: string, conflict: string) =>
  `/projects/${encodeURIComponent(project)}/sync-conflicts/${encodeURIComponent(conflict)}`;
