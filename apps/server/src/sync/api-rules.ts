/**
 * Rules and views of the sync API (SY-4): checks that keep the sync rules
 * true at the API border, and the shapes returned to clients.
 */
import { Cron } from 'croner';
import { countUnreported } from './engine/write-back.ts';
import { DEFAULT_COLUMNS, type Column, type SyncMapping } from '@runlane/shared';
import type {
  SyncBoardRow,
  SyncConflictRow,
  SyncLinkRow,
  SyncRunRow,
  SyncSourceRow,
} from '@runlane/db';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { readKeyScope } from '../runs/key-scope.ts';
import type { SyncServices } from './api-ports.ts';

export const unavailable = () =>
  new AppError(503, 'sync.unavailable', 'Der Abgleich ist auf diesem Server nicht verfügbar.');

/** Engine and registry, or 503 if they are not wired in. */
export function services(ctx: AppContext): SyncServices {
  if (!ctx.sync) throw unavailable();
  return ctx.sync;
}

export function assertSchedule(schedule: string | null | undefined): void {
  if (!schedule) return;
  try {
    new Cron(schedule, { mode: '5-part', paused: true });
  } catch {
    throw new AppError(400, 'sync.invalid_schedule', 'Der Zeitplan ist ungültig.');
  }
}

/**
 * The connection must exist and be usable for sync: not failed, and its key reach (HW-3,
 * `use_for_runs`) must not exclude the project. `projectId` is `null` when only the connection is
 * checked (a source without link) and `'new'` for a project created in the same request.
 */
export function assertConnectionUsable(
  ctx: AppContext,
  connectionId: string | null,
  projectId: string | 'new' | null,
): void {
  if (connectionId === null) return;
  const connection = ctx.repos.connections.get(connectionId);
  if (!connection) {
    throw new AppError(400, 'sync.connection_not_found', 'Die Verbindung gibt es nicht.');
  }
  const unusable = () =>
    new AppError(
      400,
      'sync.connection_unusable',
      'Die Verbindung ist für den Abgleich nicht nutzbar.',
    );
  if (connection.status === 'error') throw unusable();
  const scope = readKeyScope(connection.config);
  if (scope.mode === 'none') throw unusable();
  // `'new'`: a project created in the same request cannot be on the list of a restricted key.
  if (scope.mode === 'projects' && projectId !== null && !scope.projects.includes(projectId)) {
    throw unusable();
  }
}

/** Columns a new project gets (the default board), for the trigger check before it exists. */
const DEFAULT_TRIGGER_ROLES: ReadonlySet<string> = new Set(
  DEFAULT_COLUMNS.filter((c) => c.trigger !== null).map((c) => c.role),
);

/**
 * Rule 1: abgeglichene Karten never land in columns with a trigger, unless the owner allows it for
 * this link (`allow_trigger_columns`, owner only, audited by the caller). `columns` is `null` for a
 * project that is created in the same request (default board; column ids cannot be known).
 * Returns whether the mapping uses a trigger column.
 */
export function assertMapping(
  mapping: SyncMapping,
  columns: Column[] | null,
  isOwner: boolean,
): { usesTrigger: boolean } {
  let usesTrigger = false;
  for (const { target } of mapping.statuses) {
    if ('column_id' in target) {
      const column = columns?.find((c) => c.id === target.column_id);
      if (!column) {
        throw new AppError(400, 'sync.unknown_column', 'Eine Spalte der Zuordnung gibt es nicht.');
      }
      if (column.trigger !== null) usesTrigger = true;
    } else if (
      columns === null
        ? DEFAULT_TRIGGER_ROLES.has(target.role)
        : columns.some((c) => c.role === target.role && c.trigger !== null)
    ) {
      usesTrigger = true;
    }
  }
  if (mapping.allow_trigger_columns && !isOwner) {
    throw new AppError(
      403,
      'sync.owner_required',
      'Spalten mit Auslöser darf nur der Besitzer freigeben.',
    );
  }
  if (usesTrigger && !mapping.allow_trigger_columns) {
    throw new AppError(
      400,
      'sync.trigger_column_forbidden',
      'Die Zuordnung zielt auf eine Spalte mit Auslöser. Das ist nur mit Freigabe des Besitzers möglich.',
    );
  }
  return { usesTrigger };
}

/** Lower-case slug from a name; unique against `taken`. */
export function slugFor(name: string, taken: (slug: string) => boolean): string {
  let base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 34);
  if (!/^[a-z]/.test(base)) base = base ? `p-${base}` : 'projekt';
  let slug = base;
  for (let n = 2; taken(slug); n += 1) slug = `${base}-${n}`;
  return slug;
}

// ---- Views ----------------------------------------------------------------------------------

export function sourceView(ctx: AppContext, row: SyncSourceRow) {
  return ctx.redactor.redactDeep({
    id: row.id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    connector: row.connector,
    name: row.name,
    config: row.config,
    connection_id: row.connection_id,
    schedule: row.schedule,
    new_boards: row.new_boards,
    status: row.status,
    last_run_at: row.last_run_at,
    next_run_at: row.next_run_at,
    last_error_code: row.last_error_code,
  });
}

export function boardView(row: SyncBoardRow, links: SyncLinkRow[]) {
  return {
    id: row.id,
    external_board_id: row.external_board_id,
    name: row.name,
    state: row.state,
    last_seen_at: row.last_seen_at,
    links: links
      .filter((l) => l.board_id === row.id)
      .map((l) => ({ id: l.id, project_id: l.project_id })),
  };
}

export function linkView(ctx: AppContext, row: SyncLinkRow) {
  const source = ctx.repos.syncSources.get(row.source_id);
  const board = ctx.repos.syncBoards.get(row.board_id);
  return {
    id: row.id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    project_id: row.project_id,
    source: { id: row.source_id, name: source?.name ?? '', connector: source?.connector ?? '' },
    board: {
      id: row.board_id,
      external_board_id: board?.external_board_id ?? '',
      name: board?.name ?? '',
    },
    direction: row.direction,
    mapping: row.mapping,
    conflict_rule: row.conflict_rule,
    status: row.status,
    last_run_at: row.last_run_at,
    next_run_at: row.next_run_at,
    last_error_code: row.last_error_code,
    open_conflicts: ctx.repos.syncConflicts.countOpenByLink(row.id),
    ...(row.direction === 'import' ? { unreported_cards: countUnreported(ctx, row.id) } : {}),
  };
}

export function runView(row: SyncRunRow) {
  return {
    id: row.id,
    link_id: row.link_id,
    kind: row.kind,
    status: row.status,
    started_at: row.started_at,
    finished_at: row.finished_at,
    counts: row.counts,
    error_code: row.error_code,
  };
}

export function conflictView(ctx: AppContext, row: SyncConflictRow) {
  const item = ctx.repos.syncItems.get(row.item_id);
  return {
    id: row.id,
    created_at: row.created_at,
    link_id: row.link_id,
    item_id: row.item_id,
    card_id: item?.card_id ?? null,
    external_id: item?.external_id ?? '',
    field: row.field,
    state: row.state,
  };
}
