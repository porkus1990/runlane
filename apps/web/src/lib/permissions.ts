/** Single source of truth for what the signed-in user may do in a project (fail closed). */
import { useQuery } from '@tanstack/react-query';
import { boardQuery } from '../board/api.ts';

export interface ProjectPermissions {
  edit: boolean;
  manage: boolean;
  review: boolean;
  /** Unrestricted caller (owner): also sees instance-wide controls such as plugins. */
  admin: boolean;
}

export const NO_PERMISSIONS: ProjectPermissions = {
  edit: false,
  manage: false,
  review: false,
  admin: false,
};

/** A missing, malformed or partly unknown field grants nothing; only literal `true` counts. */
export function resolvePermissions(raw: unknown): ProjectPermissions {
  if (typeof raw !== 'object' || raw === null) return NO_PERMISSIONS;
  const field = raw as Record<string, unknown>;
  return {
    edit: field.edit === true,
    manage: field.manage === true,
    review: field.review === true,
    admin: field.admin === true,
  };
}

/** Rights in a project; while the board loads (or failed) nothing is allowed and `ready` is false. */
export function useProjectPermissions(slug: string): ProjectPermissions & { ready: boolean } {
  const board = useQuery(boardQuery(slug));
  if (!board.data) return { ...NO_PERMISSIONS, ready: false };
  return { ...resolvePermissions(board.data.permissions), ready: true };
}
