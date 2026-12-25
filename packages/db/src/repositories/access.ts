import { and, asc, eq, ne, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { memberships, identities } from '../schema/access.ts';
import { users } from '../schema/users.ts';
import { crud } from './crud.ts';

export function accessRepository(db: Db) {
  const members = crud(db, memberships);
  const accounts = crud(db, identities);
  /** Active accounts that can see the project: not removed, not locked, owner or member. */
  const withAccess = (project: string, ...more: SQL[]) =>
    db
      .select({ id: users.id, name: users.name })
      .from(users)
      .leftJoin(identities, eq(identities.user_id, users.id))
      .where(
        and(
          sql`${users.deleted_at} IS NULL`,
          sql`coalesce(${identities.disabled}, 0) = 0`,
          sql`(${users.role} = 'owner' OR EXISTS (SELECT 1 FROM ${memberships} WHERE ${memberships.user_id} = ${users.id} AND ${memberships.project_id} = ${project}))`,
          ...more,
        ),
      );
  return {
    /** Who can be given a card of the project; ids and names only. */
    people: (project: string) =>
      withAccess(project).orderBy(asc(users.name), asc(users.id)).limit(500).all(),
    hasProjectAccess: (user: string, project: string): boolean =>
      withAccess(project, eq(users.id, user)).limit(1).get() !== undefined,
    members,
    accounts,
    identity: (user: string) => accounts.findOne(eq(identities.user_id, user)),
    bySubject: (issuer: string, sub: string) =>
      accounts.findOne(and(eq(identities.issuer, issuer), eq(identities.subject, sub))),
    projects: (user: string) => members.list(eq(memberships.user_id, user)),
    /** Whether anyone but the owner is a member of the project (of any project without one). */
    sharedProject: (project?: string): boolean =>
      !!db
        .select({ id: memberships.id })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.user_id))
        .where(
          and(
            project === undefined ? undefined : eq(memberships.project_id, project),
            ne(users.role, 'owner'),
          ),
        )
        .limit(1)
        .get(),
    membership: (user: string, project: string) =>
      members.findOne(and(eq(memberships.user_id, user), eq(memberships.project_id, project))),
  };
}
