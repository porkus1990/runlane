/** Shapes of the board API (docs/api/board.md). Local shim until `packages/shared` has them. */
import type {
  Actor,
  Card,
  CardComment,
  CardEvent,
  Column,
  ColumnRole,
  Project,
  ProjectRepo,
} from '@runlane/shared';

export type ApiCard = Card & { ref: string };

export type BoardCard = Pick<
  ApiCard,
  | 'id'
  | 'project_id'
  | 'column_id'
  | 'number'
  | 'title'
  | 'kind'
  | 'priority'
  | 'labels'
  | 'assignee'
  | 'depends_on'
  | 'due_at'
  | 'ref'
> & {
  body?: string;
  /** Set for cards the sync created. */
  external_ref?: ApiCard['external_ref'];
  schedule: boolean | ApiCard['schedule'];
  pr: Pick<NonNullable<ApiCard['pr']>, 'number' | 'checks'> | null;
};

export type ProjectSummary = Project & {
  permissions?: { edit: boolean; review: boolean; manage: boolean };
  card_counts: Partial<Record<ColumnRole, number>>;
};

export interface BoardData {
  /** Always sent by the server; a client treats a missing field as no rights (`lib/permissions.ts`). */
  permissions: { edit: boolean; manage: boolean; review: boolean; admin: boolean };
  project: Project;
  columns: Column[];
  repos: ProjectRepo[];
  cards: BoardCard[];
}

export interface CardLink {
  id: string;
  ref: string;
  title: string;
  column_id: string;
  archived: boolean;
  done: boolean;
}

export interface CardDetail {
  card: ApiCard;
  comments: CardComment[];
  events: CardEvent[];
  external_pending?: { id: string; tool: string; run_id: string }[];
  dependencies: CardLink[];
  dependents: CardLink[];
  /** Parts of this task that a run turned into cards. */
  follow_ups?: CardLink[];
  /** The card whose run created this one. */
  origin?: { ref: string; title: string } | null;
}

export type { Actor };
