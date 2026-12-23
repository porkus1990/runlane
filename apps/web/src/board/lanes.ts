/** The four states of the board across projects, and which column of a project stands for each. */
import type { Column, ColumnRole } from '@runlane/shared';

export const lanes = ['open', 'running', 'attention', 'done'] as const;
export type Lane = (typeof lanes)[number];

/** In order of preference; a project need not have every role. */
export const LANE_ROLES: Record<Lane, ColumnRole[]> = {
  open: ['backlog', 'todo', 'ready'],
  running: ['running'],
  attention: ['review', 'waiting', 'blocked'],
  done: ['done'],
};

export function targetColumn<C extends Pick<Column, 'role'>>(
  columns: C[],
  lane: Lane,
): C | undefined {
  for (const role of LANE_ROLES[lane]) {
    const found = columns.find((c) => c.role === role);
    if (found) return found;
  }
  return undefined;
}
