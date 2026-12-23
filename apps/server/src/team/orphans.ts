import type { AppContext } from '../context.ts';

/**
 * Active members (role `member`, not removed, not disabled) without a membership in any project
 * (HD-4). After the upgrade from Alpha 1 these accounts can sign in but see no project, because
 * migration `0001_access` adds the tables without assigning anyone. Owners are not counted: they
 * see every project.
 */
export function membersWithoutAccess(ctx: AppContext): string[] {
  const { users, access } = ctx.repos;
  return users
    .list()
    .filter((user) => user.role === 'member' && !user.deleted_at)
    .filter((user) => !access.identity(user.id)?.disabled)
    .filter((user) => access.projects(user.id).length === 0)
    .map((user) => user.id);
}
