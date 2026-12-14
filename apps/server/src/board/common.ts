/** Lookups and helpers shared by the board services. */
import { sortKeyBetween } from '@werkbank/db';
import type { Card, Column, Project } from '@werkbank/shared';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import type { Position } from './schemas.ts';

/** Card as returned by the API: `ref` is the displayed identifier, e.g. `DEMO-3`. */
export type ApiCard = Card & { ref: string };

export const cardRef = (project: Pick<Project, 'slug'>, card: Pick<Card, 'number'>): string =>
  `${project.slug.toUpperCase()}-${card.number}`;

export const apiCard = (project: Pick<Project, 'slug'>, card: Card): ApiCard => ({
  ...card,
  ref: cardRef(project, card),
});

/** Adds `ref` to cards of any projects. */
export function apiCards(ctx: AppContext, cards: Card[]): ApiCard[] {
  const projects = new Map(ctx.repos.projects.list().map((p) => [p.id, p]));
  return cards.map((card) => apiCard(projects.get(card.project_id)!, card));
}

/** Project by id or slug. */
export function findProject(ctx: AppContext, idOrSlug: string): Project {
  const project = ctx.repos.projects.get(idOrSlug) ?? ctx.repos.projects.findBySlug(idOrSlug);
  if (!project) throw notFound();
  return project;
}

/** Card by id or reference (`SLUG-42`, case-insensitive). */
export function findCard(ctx: AppContext, idOrRef: string): { card: Card; project: Project } {
  let card = ctx.repos.cards.get(idOrRef);
  if (!card) {
    const match = /^(.+)-(\d+)$/.exec(idOrRef);
    const project = match && ctx.repos.projects.findBySlug(match[1]!.toLowerCase());
    if (project) card = ctx.repos.cards.findByNumber(project.id, Number(match[2]));
  }
  if (!card) throw notFound();
  return { card, project: ctx.repos.projects.get(card.project_id)! };
}

export function findColumn(ctx: AppContext, id: string): Column {
  const column = ctx.repos.columns.get(id);
  if (!column) throw notFound();
  return column;
}

/**
 * Sort key for an item placed among `siblings` (sorted, without the item itself). `after_id` wins
 * over `before_id`, so a stale second neighbour does not matter.
 */
export function sortFor(
  siblings: ReadonlyArray<{ id: string; sort: string }>,
  { after_id, before_id }: Position,
): string {
  const indexOf = (id: string) => {
    const index = siblings.findIndex((s) => s.id === id);
    if (index < 0) {
      throw new AppError(
        409,
        'board.invalid_neighbor',
        'Die Nachbarposition ist nicht mehr gültig.',
      );
    }
    return index;
  };
  for (const id of [after_id, before_id]) if (id !== null) indexOf(id);

  let index = siblings.length;
  if (after_id !== null) index = indexOf(after_id) + 1;
  else if (before_id !== null) index = indexOf(before_id);
  return sortKeyBetween(siblings[index - 1]?.sort ?? null, siblings[index]?.sort ?? null);
}
