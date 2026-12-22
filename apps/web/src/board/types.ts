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
} from '@werkbank/shared';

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
  | 'ref'
> & {
  body?: string;
  schedule: boolean | ApiCard['schedule'];
  pr: Pick<NonNullable<ApiCard['pr']>, 'number' | 'checks'> | null;
};

export type ProjectSummary = Project & {
  permissions?: { edit: boolean; review: boolean; manage: boolean };
  card_counts: Partial<Record<ColumnRole, number>>;
};

export interface BoardData {
  permissions?: { edit: boolean; manage: boolean; review: boolean };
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
}

export type { Actor };
