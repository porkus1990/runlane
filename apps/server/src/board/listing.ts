/** Shared parts of the paged list endpoints: visibility scope, cursors and the limit rules. */
import { z } from 'zod';
import { restricted } from '../auth/access.ts';
import type { Auth } from '../auth/guard.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';

export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 200;

/** `limit` and `cursor` of a paged list. */
export const pageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE).default(DEFAULT_PAGE),
  cursor: z.string().min(1).max(500).optional(),
});

/**
 * Projects the caller may see, `null` for everything (owner and unrestricted accounts). Mirrors
 * `visible()` in `auth/access.ts`: a member sees projects they hold a membership in, a
 * project-bound token only its project.
 */
export function visibleProjects(ctx: AppContext, auth: Auth | null): string[] | null {
  if (!auth) return [];
  if (!restricted(auth)) return null;
  if (auth.kind === 'token') return auth.token.project_id ? [auth.token.project_id] : [];
  return ctx.repos.access.projects(auth.user.id).map((m) => m.project_id);
}

export const encodeCursor = (parts: readonly string[]): string =>
  Buffer.from(JSON.stringify(parts)).toString('base64url');

/** Decodes a cursor of exactly `size` strings; anything else is a client error. */
export function decodeCursor(cursor: string, size: number): string[] {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      Array.isArray(value) &&
      value.length === size &&
      value.every((part) => typeof part === 'string' && part.length > 0 && part.length < 200)
    )
      return value as string[];
  } catch {
    // Falls through to the error below.
  }
  throw new AppError(400, 'board.invalid_cursor', 'Ungültiger Seitenverweis.');
}
