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

export type ProjectSummary = Project & { card_counts: Partial<Record<ColumnRole, number>> };

export interface BoardData {
  permissions?: { edit: boolean; manage: boolean; review: boolean };
  project: Project;
  columns: Column[];
  repos: ProjectRepo[];
  cards: ApiCard[];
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
